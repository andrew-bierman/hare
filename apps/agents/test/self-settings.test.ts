// An agent changing its own settings (`tools.selfSettings`), through real chat, voice, scheduled and API turns.
import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
	ask,
	call,
	connect,
	definition,
	done,
	type Frame,
	seedAgent,
	seedBillingOrg,
	seedMember,
	sendChat,
} from './helpers'
import { TOOL_CALL_PREFIX } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

const change = (path: string, value: unknown) =>
	`${TOOL_CALL_PREFIX}hare_change_settings:${JSON.stringify({ changes: [{ path, value }] })}`
const read = (view: string) => `${TOOL_CALL_PREFIX}hare_settings:${JSON.stringify({ view })}`

let orgId: string
beforeAll(async () => {
	orgId = await seedBillingOrg({ balance: 1_000_000_000 })
	await seedMember({ orgId, userId: 'user-1', role: 'owner' })
	await env.DB.prepare('update model_catalog set voices = ? where id = ?')
		.bind(JSON.stringify(['asteria', 'luna']), '@cf/deepgram/aura-1')
		.run()
}, 60_000)

async function versions(agentId: string) {
	const { results } = await env.DB.prepare(
		'select number, created_by as createdBy, definition from agent_versions where agent_id = ? order by number',
	)
		.bind(agentId)
		.all<{ number: number; createdBy: string | null; definition: string }>()
	return results.map((row) => ({
		...row,
		definition: JSON.parse(row.definition) as { instructions: string },
	}))
}

function approvalIn(frames: Frame[]) {
	for (const { body } of frames) {
		if (typeof body !== 'string' || !body.startsWith('{')) continue
		const chunk = JSON.parse(body) as { type?: string; approvalId?: string; toolCallId?: string }
		if (chunk.type === 'tool-approval-request') return chunk
	}
	return null
}

/** Sends a message whose tool call must wait, then answers it. */
async function askAndAnswer(agentId: string, text: string, approved: boolean) {
	const { ws, frames } = await connect(agentId)
	await done(frames, sendChat(ws, text).request)
	const approval = approvalIn(frames)
	expect(approval).not.toBeNull()
	expect(await versions(agentId)).toHaveLength(1)
	ws.send(
		JSON.stringify({ ...approval, type: 'cf_agent_tool_approval', approved, autoContinue: true }),
	)
	await vi.waitFor(
		async () => {
			const page = await call<{
				messages: { role: string; parts: { state?: string; output?: unknown }[] }[]
			}>(ws, 'getHistoryPage')
			const states = page.messages.flatMap((m) => m.parts.map((p) => p.state))
			expect(states.some((s) => s === 'output-available' || s === 'output-denied')).toBe(true)
		},
		{ timeout: 5000 },
	)
	const history = JSON.stringify(await call(ws, 'getHistoryPage'))
	ws.close()
	return history
}

describe('in chat', () => {
	it('reads its settings without asking, for an agent that never chose', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		const reply = await ask(agentId, read('settings'))
		expect(reply).toContain('Be brief.')
		expect(reply).toContain('changeable')
		expect(await ask(agentId, read('models'))).toContain('@cf/test/thinker')
	})

	it('saves a version in the member’s name only once they approve', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		await askAndAnswer(agentId, change('instructions', 'Be thorough.'), true)
		await vi.waitFor(async () => expect(await versions(agentId)).toHaveLength(2))
		expect((await versions(agentId))[1]).toMatchObject({
			createdBy: 'user-1',
			definition: { instructions: 'Be thorough.' },
		})
	})

	it('changes nothing when they deny', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		await askAndAnswer(agentId, change('instructions', 'Be evil.'), false)
		expect(await versions(agentId)).toHaveLength(1)
	})

	it('cannot loosen its approvals even when they approve', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		const history = await askAndAnswer(agentId, change('tools.approval.browser', 'always'), true)
		expect(history).toContain('cannot be changed from chat')
		expect(await versions(agentId)).toHaveLength(1)
	})

	it('acts with the member’s own role', async () => {
		const memberOrg = await seedBillingOrg({ balance: 1_000_000_000 })
		const agentId = await seedAgent(definition(), 'active', memberOrg)
		const history = await askAndAnswer(agentId, change('instructions', 'Mine now.'), true)
		expect(history).toContain('Your role cannot do this')
		expect(await versions(agentId)).toHaveLength(1)
	})

	it('has neither tool when the setting is off', async () => {
		const agentId = await seedAgent(definition({ tools: { selfSettings: false } }), 'active', orgId)
		await ask(agentId, 'hello')
		const { tools } = await (await agent(agentId)).lastTurnToolsForTest()
		expect(tools.filter((name) => name.startsWith('hare_'))).toEqual([])
	})
})

describe('where nobody can confirm', () => {
	it('refuses on a voice turn', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		const { text } = await (
			await agent(agentId)
		).voiceTurnForTest(change('instructions', 'Spoken.'))
		expect(text).toContain('Not changed')
		expect(await versions(agentId)).toHaveLength(1)
	})

	it('refuses in a scheduled run', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		const { ws } = await connect(agentId)
		const { id } = await call<{ id: string }>(ws, 'createScheduledTask', [
			{
				name: 'Daily',
				prompt: change('instructions', 'Scheduled.'),
				schedule: 'every day at 09:00',
			},
		])
		await (await agent(agentId)).runScheduledTaskForTest(id)
		await vi.waitFor(
			async () => expect(JSON.stringify(await call(ws, 'getHistoryPage'))).toContain('Not changed'),
			{ timeout: 5000 },
		)
		expect(await versions(agentId)).toHaveLength(1)
		ws.close()
	})

	it('refuses in an API run', async () => {
		const agentId = await seedAgent(definition(), 'active', orgId)
		const res = await exports.default.runAgent({
			orgId,
			agentId,
			userId: 'user-1',
			prompt: change('instructions', 'From the API.'),
		})
		expect(JSON.stringify(res)).toContain('Not changed')
		expect(await versions(agentId)).toHaveLength(1)
	})
})
