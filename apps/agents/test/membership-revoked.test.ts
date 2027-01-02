// A socket, a schedule or a webhook outlives the membership it was started under. Each turn checks it again.
import { runInDurableObject } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { addOrgProviderKey, createDb } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit'
import { getAgentByName } from 'agents'
import { afterEach, expect, it, vi } from 'vitest'
import {
	call,
	connect,
	connectToken,
	definition,
	done,
	ledgerOf,
	ORIGIN,
	seedAgent,
	seedBillingOrg,
	seedMember,
	sendChat,
	streamedText,
} from './helpers'
import { STUB_REPLY } from './stub'
import type { HareChat as TestHareChat } from './worker'

const USER = 'user-1'
const KEK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='

afterEach(() => env.DB.prepare('delete from account_deletions').run())

/** An agent in its own org, with the member's connected socket after one answered, charged turn. */
async function seedChat(def: unknown = definition()) {
	const orgId = await seedBillingOrg({ balance: 1_000_000 })
	await seedMember({ orgId, userId: USER, role: 'owner' })
	await env.DB.prepare('update org_billing set voice_enabled = 1 where organization_id = ?')
		.bind(orgId)
		.run()
	const agentId = await seedAgent(def, 'active', orgId)
	const stub = await getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, USER),
	)
	const { ws, frames } = await connect(agentId)
	expect(await streamedText(frames, sendChat(ws, 'hello').request)).toBe(STUB_REPLY.join(''))
	await vi.waitFor(async () => expect((await ledgerOf(orgId)).charges).toHaveLength(1))
	const modelCalls = async () => (await stub.stubCallsForTest()).stream
	const before = await modelCalls()
	return {
		orgId,
		agentId,
		stub,
		ws,
		frames,
		removeMember: () =>
			env.DB.prepare('delete from member where organization_id = ? and user_id = ?')
				.bind(orgId, USER)
				.run(),
		/** Nothing ran and nothing was charged since the first turn. */
		expectNoSpend: async () => {
			expect(await modelCalls()).toBe(before)
			expect((await ledgerOf(orgId)).charges).toHaveLength(1)
		},
	}
}

it('should refuse a message on an open socket once the member was removed, and charge nothing', async () => {
	const chat = await seedChat()
	await chat.removeMember()
	const { request } = sendChat(chat.ws, 'still here?')
	await done(chat.frames, request)
	const last = chat.frames.filter((frame) => frame.id === request).at(-1)
	expect(last?.error).toBe(true)
	expect(String(last?.body)).toMatch(/not a member/i)
	await chat.expectNoSpend()

	// The connect token is still valid for minutes, but opens no new socket.
	const name = connectInstanceName(chat.agentId, USER)
	const token = await connectToken({ oid: chat.orgId, aid: chat.agentId, do: name })
	const again = await exports.default.fetch(
		`https://hare-agents.test/agents/hare-chat/${name}?hare_token=${token}`,
		{ headers: { Upgrade: 'websocket', Origin: ORIGIN } },
	)
	expect(again.status).toBe(403)

	await seedMember({ orgId: chat.orgId, userId: USER, role: 'member' })
	expect(await streamedText(chat.frames, sendChat(chat.ws, 'back').request)).toBe(
		STUB_REPLY.join(''),
	)
	chat.ws.close()
})

it('should refuse a turn for a member whose account is being deleted, in an organization others stay in', async () => {
	const chat = await seedChat()
	await seedMember({ orgId: chat.orgId, userId: 'stays', role: 'member' })
	// Recorded, but the job has not yet taken them out of the shared organization.
	await env.DB.prepare(
		'insert into account_deletions (user_id, step, attempts, next_attempt_at, created_at) values (?, ?, 0, 0, 0)',
	)
		.bind(USER, 'recorded')
		.run()

	const { request } = sendChat(chat.ws, 'still here?')
	await done(chat.frames, request)
	const last = chat.frames.filter((frame) => frame.id === request).at(-1)
	expect(last?.error).toBe(true)
	expect(String(last?.body)).toMatch(/being deleted/i)
	await chat.expectNoSpend()
	chat.ws.close()
})

it("should not run a removed member's scheduled task, webhook event or API run", async () => {
	const chat = await seedChat()
	const { id } = await call<{ id: string }>(chat.ws, 'createScheduledTask', [
		{ name: 'Daily', prompt: 'hello', schedule: 'every day at 09:00' },
	])
	await chat.removeMember()

	await chat.stub.runScheduledTaskForTest(id)
	const refused = await runInDurableObject(chat.stub, (instance) =>
		instance
			.handleEvent({
				webhookId: crypto.randomUUID(),
				timestamp: Date.now(),
				body: '{}',
				orgId: chat.orgId,
			})
			.then(
				() => 'accepted',
				(error: Error) => error.message,
			),
	)
	expect(refused).toMatch(/not a member/i)
	expect(
		await exports.default.runAgent({
			orgId: chat.orgId,
			agentId: chat.agentId,
			userId: USER,
			prompt: 'hello',
		}),
	).toMatchObject({ ok: false, status: 'FORBIDDEN' })
	await chat.expectNoSpend()

	await seedMember({ orgId: chat.orgId, userId: USER, role: 'owner' })
	const [task] = await call<Array<{ lastError: string | null }>>(chat.ws, 'listScheduledTasks')
	expect(task?.lastError).toMatch(/not a member/i)
	chat.ws.close()
})

it('should end a voice call at the next utterance once the member was removed', async () => {
	const chat = await seedChat(
		definition({ voice: { enabled: true, stt: { model: GEMINI_LIVE_STT_MODEL_ID } } }),
	)
	await addOrgProviderKey(createDb(env.DB), {
		organizationId: chat.orgId,
		provider: 'google',
		plaintext: 'AIza-voice-secret-key',
		kek: KEK,
	})
	const statuses = () => chat.frames.filter((f) => f.type === 'status').map((f) => f.status)
	chat.ws.send(JSON.stringify({ type: 'start_call', preferred_format: 'pcm16' }))
	await vi.waitFor(() => expect(statuses()).toContain('listening'), { timeout: 15_000 })
	await chat.removeMember()
	await chat.stub.geminiSendForTest(0, [
		{ inputTranscription: { text: 'Are you there?' } },
		{ turnComplete: true },
	])
	await vi.waitFor(() => expect(statuses().at(-1)).toBe('idle'), { timeout: 15_000 })
	await vi.waitFor(async () =>
		expect((await ledgerOf(chat.orgId)).charges.map((c) => c.meter)).toEqual([
			'tokens',
			'voice_sec',
		]),
	)
	chat.ws.close()
}, 40_000)
