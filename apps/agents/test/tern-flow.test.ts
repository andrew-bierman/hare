// End-to-end proof of the Tern flow on Hare: a Standard Webhooks-signed event POST wakes the agent's
// thread and runs a metered turn, the `soft_events` cap downgrades event turns while a chat turn keeps
// the primary model, and a completed event turn with no client connected sends Web Push. Every hop runs
// for real — the Worker's fetch, D1, and the HareChat Durable Object — with the test Worker's stub
// models and push service standing in for the outside world, so nothing here reaches the network.
import { env, exports } from 'cloudflare:workers'
import { charge, createDb } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { agentWebhookEndpoints } from '@hare/data/schema'
import {
	base64UrlDecode,
	decryptPushPayload,
	encryptWebhookSecret,
	generatePushSubscriptionKeys,
	generateVapidKeys,
	generateWebhookSecret,
	signStandardWebhook,
	WEBHOOK_HEADERS,
	webhookSecretAad,
} from '@hare/kit'
import { getAgentByName } from 'agents'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { chargesOf, connect, definition, seedAgent, sendChat, streamedText } from './helpers'
import { STUB_REPLY } from './stub'
// Type-only: importing the agent's module graph into a test file overflows the vitest pool's socket.
import type { HareChat as TestHareChat } from './worker'

const ORG = 'org-1'
const USER = 'user-1'
const AGENTS_ORIGIN = 'https://hare-agents.test'

/** A base64 32-byte `WEBHOOK_KEK` for this file's endpoint secrets, as `WEBHOOK_KEK` is configured in production. */
const KEK = (() => {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary)
})()

/**
 * The Worker's `env` is the object its entrypoint reads, so setting `WEBHOOK_KEK` here configures the
 * webhook route the way a deployment's secret does, without adding a binding to the test wrangler config.
 */
beforeAll(() => {
	;(env as unknown as Record<string, unknown>).WEBHOOK_KEK = KEK
})

afterAll(() => {
	delete (env as unknown as Record<string, unknown>).WEBHOOK_KEK
})

/** One queued submission, as Think inspects it. */
type SubmissionView = {
	submissionId: string
	idempotencyKey?: string
	status: string
	error?: string
	metadata?: Record<string, unknown>
}

/** One turn row from `getTurns`. */
type TurnView = {
	requestId: string
	model: string
	answeredBy: string | null
	fallback: boolean
	status: string | null
	origin: string
	costMicroUsd: number
}

/** One stored message of the thread, as the raw history pager returns it. */
type StoredMessage = { role: string; parts: Array<{ type: string; text?: string }> }

/** One Web Push request the test Worker captured instead of sending. */
type PushRequest = { url: string; headers: Record<string, string>; bodyB64: string }

/**
 * What this file reads back from the thread's Durable Object over RPC. Think's own return types carry
 * `unknown` (parsed JSON, UI message parts), which Workers RPC types as `never`, so the stub is viewed
 * through the shapes the assertions use.
 */
type ThreadRpc = {
	listSubmissions(options?: { limit?: number }): Promise<SubmissionView[]>
	waitForSubmission(
		submissionId: string,
		options?: { timeoutMs?: number },
	): Promise<SubmissionView | null>
	getTurns(limit?: number): Promise<TurnView[]>
	getHistoryPage(request?: { limit?: number }): Promise<{
		messages: StoredMessage[]
		nextBefore: string | null
	}>
	stubCallsForTest(): Promise<{ stream: number; summaries: number; webSearch: number }>
	configurePushForTest(
		options: {
			publicKey: string
			privateKey: string
			subject?: string
			statuses?: Record<string, number>
		} | null,
	): Promise<void>
	pushRequestsForTest(): Promise<PushRequest[]>
}

/** The thread the webhook wakes: `{agentId}.{targetUserId}`, as `connectInstanceName` names it. */
async function thread(agentId: string): Promise<ThreadRpc> {
	const namespace = env.HareChat as unknown as DurableObjectNamespace<TestHareChat>
	const stub: ThreadRpc = await getAgentByName(namespace, connectInstanceName(agentId, USER))
	return stub
}

/** The target user and one enabled webhook endpoint for `agentId`, sealed under this file's KEK. */
async function seedWebhookEndpoint(agentId: string) {
	await env.DB.prepare(
		'insert or ignore into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, 1, ?, ?)',
	)
		.bind(USER, 'User One', 'user-1@example.com', Date.now(), Date.now())
		.run()
	const endpointId = `ep-${crypto.randomUUID()}`
	const secret = generateWebhookSecret()
	const sealed = await encryptWebhookSecret({
		kek: KEK,
		plaintext: secret,
		aad: webhookSecretAad({ organizationId: ORG, agentId, endpointId }),
	})
	await createDb(env.DB).insert(agentWebhookEndpoints).values({
		id: endpointId,
		agentId,
		organizationId: ORG,
		targetUserId: USER,
		secretCiphertext: sealed.ciphertext,
		secretIv: sealed.iv,
		enabled: true,
		createdBy: USER,
	})
	return { endpointId, secret }
}

/** A Pigeon-style signed event POST to the agent's public webhook URL, through the Worker's own fetch. */
async function postEvent(options: {
	agentId: string
	endpointId: string
	secret: string
	webhookId?: string
	body?: string
	timestamp?: number
	signature?: string
}) {
	const webhookId = options.webhookId ?? `msg_${crypto.randomUUID()}`
	const body =
		options.body ?? JSON.stringify({ event: 'pigeon.message.received', text: 'A reply arrived.' })
	const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000)
	const signature =
		options.signature ??
		(await signStandardWebhook({ secret: options.secret, id: webhookId, timestamp, body }))
	const res = await exports.default.fetch(
		`${AGENTS_ORIGIN}/hooks/agents/${encodeURIComponent(options.agentId)}/${encodeURIComponent(options.endpointId)}`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				[WEBHOOK_HEADERS.id]: webhookId,
				[WEBHOOK_HEADERS.timestamp]: String(timestamp),
				[WEBHOOK_HEADERS.signature]: signature,
			},
			body,
		},
	)
	return { res, webhookId, body }
}

/** The submission the accepted event queued (`webhook:<id>`), once it has settled. */
async function settledEvent(agentId: string, webhookId: string) {
	const stub = await thread(agentId)
	const key = `webhook:${webhookId}`
	const queued = await vi.waitFor(
		async () => {
			const match = (await stub.listSubmissions({ limit: 20 })).find(
				(s) => s.idempotencyKey === key,
			)
			if (!match) throw new Error(`No submission queued for ${key} yet`)
			return match
		},
		{ timeout: 10_000 },
	)
	return stub.waitForSubmission(queued.submissionId, { timeoutMs: 10_000 })
}

/** Today's spend for `agentId`, posted through the ledger exactly as a turn's charge posts it. */
async function spendToday(agentId: string, microUsd: number) {
	const posted = await charge(createDb(env.DB), {
		orgId: ORG,
		ref: `fixture:${crypto.randomUUID()}`,
		chargeMicroUsd: microUsd,
		baseMicroUsd: microUsd,
		meter: 'tokens',
		agentId,
		userId: USER,
		model: '@cf/test/plain',
	})
	expect(posted).toBe(true)
}

/** The endpoint's recorded last delivery status. */
async function lastStatus(endpointId: string) {
	const row = await env.DB.prepare('select last_status from agent_webhook_endpoints where id = ?')
		.bind(endpointId)
		.first<{ last_status: string | null }>()
	return row?.last_status ?? null
}

describe('Tern flow: a signed event runs a turn', () => {
	it('accepts the signed POST, runs a metered event turn, and frames the payload as untrusted data', async () => {
		const agentId = await seedAgent(definition({ name: 'Pigeon' }))
		const { endpointId, secret } = await seedWebhookEndpoint(agentId)

		const { res, webhookId, body } = await postEvent({ agentId, endpointId, secret })
		expect(res.status).toBe(202)
		expect(await res.json()).toEqual({ ok: true, status: 'queued' })

		const submission = await settledEvent(agentId, webhookId)
		expect(submission?.status).toBe('completed')
		expect(submission?.metadata).toMatchObject({ origin: 'event', webhookId })

		const stub = await thread(agentId)
		const [turn] = await stub.getTurns(1)
		expect(turn).toMatchObject({
			status: 'completed',
			origin: 'event',
			model: '@cf/test/plain',
			answeredBy: '@cf/test/plain',
			fallback: false,
		})
		expect(turn?.costMicroUsd).toBeGreaterThan(0)

		const page = await stub.getHistoryPage({ limit: 10 })
		const asked = page.messages
			.filter((m) => m.role === 'user')
			.flatMap((m) => m.parts.filter((p) => p.type === 'text').map((p) => p.text))
			.join('\n')
		expect(asked).toContain('An external webhook event arrived.')
		expect(asked).toContain(`Event ID: ${webhookId}`)
		expect(asked).toContain(body)
		expect(page.messages.some((m) => m.role === 'assistant')).toBe(true)

		// The edge recorded the delivery, and the turn was charged to the org's ledger.
		expect(await lastStatus(endpointId)).toBe('accepted')
		const charges = await chargesOf(agentId)
		expect(charges).toHaveLength(1)
		expect(charges[0]).toMatchObject({
			meter: 'tokens',
			model: '@cf/test/plain',
			turnId: turn?.requestId,
			userId: USER,
		})
	})

	it('rejects a bad signature, a stale timestamp and a replayed id, and runs the turn once', async () => {
		const agentId = await seedAgent(definition())
		const { endpointId, secret } = await seedWebhookEndpoint(agentId)
		const stub = await thread(agentId)

		const forged = await postEvent({
			agentId,
			endpointId,
			secret,
			signature: 'v1,aW52YWxpZHNpZ25hdHVyZQ==',
		})
		expect(forged.res.status).toBe(401)
		expect(await forged.res.json()).toMatchObject({ error: 'UNAUTHORIZED' })

		const stale = await postEvent({
			agentId,
			endpointId,
			secret,
			timestamp: Math.floor(Date.now() / 1000) - 301,
		})
		expect(stale.res.status).toBe(401)
		expect(await lastStatus(endpointId)).toBe('rejected')
		expect(await stub.getTurns(5)).toEqual([])

		const accepted = await postEvent({ agentId, endpointId, secret, webhookId: 'msg_replayed' })
		expect(accepted.res.status).toBe(202)
		const replay = await postEvent({ agentId, endpointId, secret, webhookId: 'msg_replayed' })
		expect(replay.res.status).toBe(200)
		expect(await replay.res.json()).toEqual({ ok: true, status: 'duplicate' })
		expect(await lastStatus(endpointId)).toBe('duplicate')

		expect((await settledEvent(agentId, 'msg_replayed'))?.status).toBe('completed')
		expect(await stub.getTurns(5)).toHaveLength(1)
		const deliveries = await env.DB.prepare(
			'select count(*) as n from webhook_deliveries where endpoint_id = ?',
		)
			.bind(endpointId)
			.first<{ n: number }>()
		// Rejected signatures and stale timestamps are never recorded; the replay is deduped by its id.
		expect(deliveries?.n).toBe(1)
	})
})

describe('Tern flow: soft_events caps', () => {
	it('downgrades an event turn past the daily cap while a chat turn keeps the primary model', async () => {
		const agentId = await seedAgent(
			definition({
				name: 'Soft cap',
				limits: { dailyCapUsd: 0.001, capMode: 'soft_events', eventHardCeilingUsd: 0.002 },
			}),
		)
		const { endpointId, secret } = await seedWebhookEndpoint(agentId)
		// 1 500 µ$ today: past the 1 000 µ$ daily cap, under the 2 000 µ$ event ceiling.
		await spendToday(agentId, 1_500)

		const { res, webhookId } = await postEvent({ agentId, endpointId, secret })
		expect(res.status).toBe(202)
		expect((await settledEvent(agentId, webhookId))?.status).toBe('completed')

		const stub = await thread(agentId)
		const [eventTurn] = await stub.getTurns(1)
		expect(eventTurn).toMatchObject({
			origin: 'event',
			status: 'completed',
			model: '@cf/test/fallback',
			answeredBy: '@cf/test/fallback',
		})
		expect((await chargesOf(agentId)).at(-1)).toMatchObject({
			model: '@cf/test/fallback',
			fallback: 1,
			turnId: eventTurn?.requestId,
		})

		// A user turn is never downgraded or blocked by the agent's daily cap in this mode.
		const { ws, frames } = await connect(agentId)
		const reply = await streamedText(frames, sendChat(ws, 'still there?').request)
		ws.close()
		expect(reply).toBe(STUB_REPLY.join(''))
		const [chatTurn] = await stub.getTurns(1)
		expect(chatTurn).toMatchObject({
			origin: 'user',
			status: 'completed',
			model: '@cf/test/plain',
			answeredBy: '@cf/test/plain',
		})
		expect((await chargesOf(agentId)).at(-1)).toMatchObject({
			model: '@cf/test/plain',
			fallback: 0,
			turnId: chatTurn?.requestId,
		})
	})

	it('stops an event turn at the hard ceiling while a chat turn still answers', async () => {
		const agentId = await seedAgent(
			definition({
				name: 'Hard ceiling',
				limits: { dailyCapUsd: 0.001, capMode: 'soft_events', eventHardCeilingUsd: 0.002 },
			}),
		)
		const { endpointId, secret } = await seedWebhookEndpoint(agentId)
		// 2 500 µ$ today: at the 2 000 µ$ event ceiling.
		await spendToday(agentId, 2_500)

		const stub = await thread(agentId)
		const modelCallsBefore = await stub.stubCallsForTest()

		const { res, webhookId } = await postEvent({ agentId, endpointId, secret })
		// The edge accepts and records the delivery; the ledger is what refuses the turn.
		expect(res.status).toBe(202)
		const submission = await settledEvent(agentId, webhookId)
		// The ledger refusal, not a crash: Think records the submission as failed with the cap's notice.
		expect(submission?.status).toBe('error')
		expect(submission?.error).toContain("This agent's daily spend cap is reached")

		// Refused before any model call: no turn row, no charge, no stub model stream.
		expect(await stub.getTurns(5)).toEqual([])
		expect(await stub.stubCallsForTest()).toEqual(modelCallsBefore)
		// Only the fixture charge: the refused turn spent nothing.
		expect(await chargesOf(agentId)).toHaveLength(1)

		const { ws, frames } = await connect(agentId)
		const reply = await streamedText(frames, sendChat(ws, 'still there?').request)
		ws.close()
		expect(reply).toBe(STUB_REPLY.join(''))
		const [chatTurn] = await stub.getTurns(1)
		expect(chatTurn).toMatchObject({ origin: 'user', status: 'completed', model: '@cf/test/plain' })
	})
})

describe('Tern flow: push for a completed event turn', () => {
	it('sends one encrypted Web Push to the target user when the event turn completes with no client connected', async () => {
		const agentId = await seedAgent(definition({ name: 'Night Watch' }))
		const { endpointId, secret } = await seedWebhookEndpoint(agentId)
		await env.DB.prepare('delete from push_subscriptions where user_id = ?').bind(USER).run()

		const vapid = await generateVapidKeys()
		const subscription = await generatePushSubscriptionKeys()
		const endpoint = `https://push.example.com/sub/${crypto.randomUUID()}`
		await env.DB.prepare(
			'insert into push_subscriptions (id, user_id, endpoint, p256dh, auth, enabled, preview, created_at, updated_at) values (?, ?, ?, ?, ?, 1, 1, ?, ?)',
		)
			.bind(
				crypto.randomUUID(),
				USER,
				endpoint,
				subscription.p256dh,
				subscription.auth,
				Date.now(),
				Date.now(),
			)
			.run()

		const stub = await thread(agentId)
		await stub.configurePushForTest({
			publicKey: vapid.publicKey,
			privateKey: vapid.privateKey,
		})

		const { res, webhookId } = await postEvent({ agentId, endpointId, secret })
		expect(res.status).toBe(202)
		expect((await settledEvent(agentId, webhookId))?.status).toBe('completed')

		await vi.waitFor(async () => expect(await stub.pushRequestsForTest()).toHaveLength(1), {
			timeout: 10_000,
		})
		const [push] = await stub.pushRequestsForTest()
		expect(push?.url).toBe(endpoint)
		expect(push?.headers.authorization).toMatch(/^vapid t=.+, k=.+$/)
		expect(push?.headers.ttl).toBe('86400')
		expect(
			JSON.parse(
				await decryptPushPayload({
					body: base64UrlDecode(push?.bodyB64 ?? ''),
					p256dh: subscription.p256dh,
					auth: subscription.auth,
					privateJwk: subscription.privateJwk,
				}),
			),
		).toEqual({
			title: 'Night Watch',
			body: STUB_REPLY.join(''),
			url: `/chat/${encodeURIComponent(agentId)}`,
		})

		await stub.configurePushForTest(null)
		await env.DB.prepare('delete from push_subscriptions where user_id = ?').bind(USER).run()
	})
})
