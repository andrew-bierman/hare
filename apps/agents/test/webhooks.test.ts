import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, getWebhookEndpoint, pruneWebhookDeliveries } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentWebhookEndpoints, orgBilling, webhookDeliveries } from '@hare/data/schema'
import {
	encryptWebhookSecret,
	generateWebhookSecret,
	signStandardWebhook,
	WEBHOOK_HEADERS,
	WEBHOOK_MAX_BODY_BYTES,
	webhookSecretAad,
} from '@hare/kit'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { handleWebhookRequest } from '../src/webhooks'
import { captureLogs, OUTSIDE_DESCRIBED, outsideError } from './outside-error'

function makeTestKek(): string {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	let binary = ''
	for (const b of bytes) binary += String.fromCharCode(b)
	return btoa(binary)
}

async function seedFixture(options?: { endpointOrgId?: string; enabled?: boolean }) {
	const db = createDb(env.DB)
	const suffix = crypto.randomUUID().slice(0, 8)
	const orgA = `org-a-${suffix}`
	const orgB = `org-b-${suffix}`
	const userId = `user-${suffix}`
	const agentId = `agent-${suffix}`
	const endpointId = `ep-${suffix}`
	const kek = makeTestKek()
	const secret = generateWebhookSecret()
	const endpointOrgId = options?.endpointOrgId ?? orgA

	await db.insert(organization).values([
		{ id: orgA, name: 'Org A', slug: orgA, createdAt: new Date() },
		{ id: orgB, name: 'Org B', slug: orgB, createdAt: new Date() },
	])
	await db.insert(user).values({
		id: userId,
		name: 'Target User',
		email: `${userId}@test.local`,
		emailVerified: true,
		createdAt: new Date(),
		updatedAt: new Date(),
	})
	await db.insert(member).values(
		[orgA, orgB].map((organizationId) => ({
			id: `m-${organizationId}`,
			organizationId,
			userId,
			role: 'member',
			createdAt: new Date(),
		})),
	)
	await db.insert(orgBilling).values([
		{ organizationId: orgA, status: 'active' },
		{ organizationId: orgB, status: 'active' },
	])
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgA,
		name: 'Webhook Agent',
		templateId: 'assistant',
		status: 'active',
	})

	const encrypted = await encryptWebhookSecret({
		kek,
		plaintext: secret,
		aad: webhookSecretAad({ organizationId: endpointOrgId, agentId, endpointId }),
	})
	await db.insert(agentWebhookEndpoints).values({
		id: endpointId,
		agentId,
		organizationId: endpointOrgId,
		targetUserId: userId,
		secretCiphertext: encrypted.ciphertext,
		secretIv: encrypted.iv,
		enabled: options?.enabled ?? true,
		createdBy: userId,
	})

	return { db, orgA, orgB, userId, agentId, endpointId, kek, secret }
}

function makeMockEnv(kek: string | undefined, handleEvent: ReturnType<typeof vi.fn>) {
	return {
		...env,
		WEBHOOK_KEK: kek,
		HareChat: {
			idFromName: (name: string) => ({ name }),
			get: (_id: unknown) => ({ handleEvent }),
		},
	} as unknown as Parameters<typeof handleWebhookRequest>[1]
}

async function makeSignedRequest(options: {
	agentId: string
	endpointId: string
	secret: string
	webhookId: string
	timestamp: number
	body: string
	signatureOverride?: string
	extraHeaders?: Record<string, string>
}) {
	const signature =
		options.signatureOverride ??
		(await signStandardWebhook({
			secret: options.secret,
			id: options.webhookId,
			timestamp: options.timestamp,
			body: options.body,
		}))
	return new Request(
		`https://hare.test/hooks/agents/${encodeURIComponent(options.agentId)}/${encodeURIComponent(options.endpointId)}`,
		{
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				[WEBHOOK_HEADERS.id]: options.webhookId,
				[WEBHOOK_HEADERS.timestamp]: String(options.timestamp),
				[WEBHOOK_HEADERS.signature]: signature,
				...options.extraHeaders,
			},
			body: options.body,
		},
	)
}

describe('handleWebhookRequest', () => {
	const nowMs = 1_700_000_000_000
	const nowSec = Math.floor(nowMs / 1000)

	beforeAll(async () => {
		await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	})

	beforeEach(async () => {
		const db = createDb(env.DB)
		await db.delete(webhookDeliveries)
		await db.delete(agentWebhookEndpoints)
	})

	it('accepts a valid signed webhook and wakes the target user DO with orgId', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn().mockResolvedValue({ status: 'queued' })
		const body = JSON.stringify({ event: 'ping' })
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_valid_1',
			timestamp: nowSec,
			body,
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(202)
		expect(await res?.json()).toEqual({ ok: true, status: 'queued' })
		expect(handleEvent).toHaveBeenCalledTimes(1)
		expect(handleEvent).toHaveBeenCalledWith({
			webhookId: 'msg_valid_1',
			timestamp: nowSec,
			body,
			orgId: f.orgA,
		})
	})

	it('verifies the exact bytes: keeps a leading BOM and refuses malformed UTF-8', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn().mockResolvedValue({ status: 'queued' })
		const testEnv = makeMockEnv(f.kek, handleEvent)
		const signed = { agentId: f.agentId, endpointId: f.endpointId, secret: f.secret }
		const body = '\uFEFF{"event":"ping"}'
		const withBom = await makeSignedRequest({
			...signed,
			webhookId: 'msg_bom',
			timestamp: nowSec,
			body,
		})
		expect((await handleWebhookRequest(withBom, testEnv, { nowMs }))?.status).toBe(202)
		expect(handleEvent).toHaveBeenCalledWith(expect.objectContaining({ body }))

		const valid = await makeSignedRequest({
			...signed,
			webhookId: 'msg_bad_utf8',
			timestamp: nowSec,
			body: '{}',
		})
		const malformed = new Request(valid.url, {
			method: 'POST',
			headers: valid.headers,
			body: new Uint8Array([0x7b, 0xff, 0x7d]),
		})
		expect((await handleWebhookRequest(malformed, testEnv, { nowMs }))?.status).toBe(400)
		expect(handleEvent).toHaveBeenCalledTimes(1)
	})

	it('hands the event to the agent before recording the delivery and accepted status', async () => {
		const f = await seedFixture()
		let deliveriesDuringHandoff = -1
		let statusDuringHandoff: string | null = 'unset'
		const handleEvent = vi.fn(async () => {
			const rows = await env.DB.prepare(
				'SELECT webhook_id FROM webhook_deliveries WHERE endpoint_id = ?',
			)
				.bind(f.endpointId)
				.all<{ webhook_id: string }>()
			deliveriesDuringHandoff = rows.results.length
			const endpoint = await env.DB.prepare(
				'SELECT last_status FROM agent_webhook_endpoints WHERE id = ?',
			)
				.bind(f.endpointId)
				.first<{ last_status: string | null }>()
			statusDuringHandoff = endpoint?.last_status ?? null
			return { status: 'queued' }
		})
		const body = JSON.stringify({ event: 'ordering' })
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_order_1',
			timestamp: nowSec,
			body,
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(202)
		expect(deliveriesDuringHandoff).toBe(0)
		expect(statusDuringHandoff).toBeNull()
		const rows = await env.DB.prepare(
			'SELECT webhook_id FROM webhook_deliveries WHERE endpoint_id = ?',
		)
			.bind(f.endpointId)
			.all<{ webhook_id: string }>()
		expect(rows.results.map((r) => r.webhook_id)).toEqual(['msg_order_1'])
		const endpoint = await env.DB.prepare(
			'SELECT last_status FROM agent_webhook_endpoints WHERE id = ?',
		)
			.bind(f.endpointId)
			.first<{ last_status: string | null }>()
		expect(endpoint?.last_status).toBe('accepted')
	})

	it('returns 503 with Retry-After when handoff fails and accepts the retry', async () => {
		const f = await seedFixture()
		const handleEvent = vi
			.fn()
			.mockRejectedValueOnce(outsideError())
			.mockResolvedValueOnce({ status: 'queued' })
		const body = JSON.stringify({ event: 'retry' })
		const make = () =>
			makeSignedRequest({
				agentId: f.agentId,
				endpointId: f.endpointId,
				secret: f.secret,
				webhookId: 'msg_retry_1',
				timestamp: nowSec,
				body,
			})
		const logs = captureLogs()
		const first = await handleWebhookRequest(await make(), makeMockEnv(f.kek, handleEvent), {
			nowMs,
		})
		logs.restore()
		expect(logs.line('Handing off webhook event failed')[1]).toEqual(OUTSIDE_DESCRIBED)
		expect(first?.status).toBe(503)
		expect(first?.headers.get('retry-after')).toBe('5')
		expect(await first?.json()).toMatchObject({ error: 'UNAVAILABLE' })
		const afterFailure = await env.DB.prepare(
			'SELECT webhook_id FROM webhook_deliveries WHERE endpoint_id = ?',
		)
			.bind(f.endpointId)
			.all<{ webhook_id: string }>()
		expect(afterFailure.results).toHaveLength(0)

		const second = await handleWebhookRequest(await make(), makeMockEnv(f.kek, handleEvent), {
			nowMs,
		})
		expect(second?.status).toBe(202)
		expect(await second?.json()).toEqual({ ok: true, status: 'queued' })
		expect(handleEvent).toHaveBeenCalledTimes(2)
	})

	it('rejects a bad signature without waking the agent or recording delivery', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn()
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_bad_sig',
			timestamp: nowSec,
			body: '{"ok":false}',
			signatureOverride: 'v1,aW52YWxpZHNpZ25hdHVyZQ==',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(401)
		expect(handleEvent).not.toHaveBeenCalled()
		const rows = await env.DB.prepare(
			'SELECT webhook_id FROM webhook_deliveries WHERE endpoint_id = ?',
		)
			.bind(f.endpointId)
			.all<{ webhook_id: string }>()
		expect(rows.results).toHaveLength(0)
	})

	it('rejects a stale timestamp outside ±5 min window', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn()
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_stale',
			timestamp: nowSec - 301,
			body: '{"stale":true}',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(401)
		expect(handleEvent).not.toHaveBeenCalled()
	})

	it('deduplicates replayed webhook-id and does not wake the agent twice', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn().mockResolvedValue({ status: 'queued' })
		const body = JSON.stringify({ event: 'once' })
		const make = () =>
			makeSignedRequest({
				agentId: f.agentId,
				endpointId: f.endpointId,
				secret: f.secret,
				webhookId: 'msg_replay',
				timestamp: nowSec,
				body,
			})
		const first = await handleWebhookRequest(await make(), makeMockEnv(f.kek, handleEvent), {
			nowMs,
		})
		const second = await handleWebhookRequest(await make(), makeMockEnv(f.kek, handleEvent), {
			nowMs,
		})
		expect(first?.status).toBe(202)
		expect(second?.status).toBe(200)
		expect(await second?.json()).toEqual({ ok: true, status: 'duplicate' })
		expect(handleEvent).toHaveBeenCalledTimes(1)
	})

	it('rejects requests addressing the wrong agent for an endpoint', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn()
		const req = await makeSignedRequest({
			agentId: 'different-agent',
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_wrong_agent',
			timestamp: nowSec,
			body: '{}',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(404)
		expect(handleEvent).not.toHaveBeenCalled()
	})

	it('rejects oversized body (>256 KiB) with 413', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn()
		const oversized = 'x'.repeat(WEBHOOK_MAX_BODY_BYTES + 1)
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_big',
			timestamp: nowSec,
			body: oversized,
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(413)
		expect(handleEvent).not.toHaveBeenCalled()
	})

	it('never allows an event to act as a different org', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn()
		// Corrupt the endpoint row so its organization_id differs from the agent's organization_id.
		await env.DB.prepare('UPDATE agent_webhook_endpoints SET organization_id = ? WHERE id = ?')
			.bind(f.orgB, f.endpointId)
			.run()

		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_cross_org',
			timestamp: nowSec,
			body: '{}',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(403)
		expect(handleEvent).not.toHaveBeenCalled()
	})

	it('refuses events for a member who left, without asking the sender to retry', async () => {
		const f = await seedFixture()
		await env.DB.prepare('delete from member where user_id = ?').bind(f.userId).run()
		const handleEvent = vi.fn().mockRejectedValue(new Error('Not a member of this organization.'))
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_left',
			timestamp: nowSec,
			body: '{}',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(403)
		expect(res?.headers.get('retry-after')).toBeNull()
		expect(handleEvent).not.toHaveBeenCalled()
		expect(await getWebhookEndpoint(f.db, f.agentId)).toMatchObject({
			lastStatus: 'rejected',
			lastRejectedAt: new Date(nowMs),
			lastRejectionReason: 'member_left',
		})
	})

	it('logs a rejection and keeps its reason and time after a later accepted delivery', async () => {
		const f = await seedFixture()
		const testEnv = makeMockEnv(f.kek, vi.fn().mockResolvedValue({ status: 'queued' }))
		const signed = {
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			timestamp: nowSec,
			body: '{}',
		}
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
		const forged = await makeSignedRequest({
			...signed,
			secret: generateWebhookSecret(),
			webhookId: 'msg_forged',
		})
		expect((await handleWebhookRequest(forged, testEnv, { nowMs }))?.status).toBe(401)
		expect(warn.mock.calls).toEqual([
			[
				'Webhook delivery rejected',
				{ agentId: f.agentId, endpointId: f.endpointId, reason: 'signature_mismatch' },
			],
		])
		warn.mockRestore()

		const valid = await makeSignedRequest({ ...signed, webhookId: 'msg_after' })
		const later = { nowMs: nowMs + 1000 }
		expect((await handleWebhookRequest(valid, testEnv, later))?.status).toBe(202)
		expect(await getWebhookEndpoint(f.db, f.agentId)).toMatchObject({
			lastStatus: 'accepted',
			lastReceivedAt: new Date(nowMs + 1000),
			lastRejectedAt: new Date(nowMs),
			lastRejectionReason: 'signature_mismatch',
		})
	})

	it('rejects disabled endpoints with 404', async () => {
		const f = await seedFixture({ enabled: false })
		const handleEvent = vi.fn()
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_disabled',
			timestamp: nowSec,
			body: '{}',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(f.kek, handleEvent), { nowMs })
		expect(res?.status).toBe(404)
		expect(handleEvent).not.toHaveBeenCalled()
	})

	it('fails closed (503) when WEBHOOK_KEK is missing', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn()
		const req = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_no_kek',
			timestamp: nowSec,
			body: '{}',
		})
		const res = await handleWebhookRequest(req, makeMockEnv(undefined, handleEvent), { nowMs })
		expect(res?.status).toBe(503)
		expect(handleEvent).not.toHaveBeenCalled()
	})

	it('prunes expired replay rows while preserving recent ones', async () => {
		const f = await seedFixture()
		const oldDate = new Date(nowMs - 25 * 60 * 60 * 1000)
		const recentDate = new Date(nowMs - 60 * 1000)
		await f.db.insert(webhookDeliveries).values([
			{ endpointId: f.endpointId, webhookId: 'old', receivedAt: oldDate },
			{ endpointId: f.endpointId, webhookId: 'recent', receivedAt: recentDate },
		])
		await pruneWebhookDeliveries(f.db, new Date(nowMs - 24 * 60 * 60 * 1000))
		const remaining = await env.DB.prepare(
			'SELECT webhook_id FROM webhook_deliveries WHERE endpoint_id = ?',
		)
			.bind(f.endpointId)
			.all<{ webhook_id: string }>()
		expect(remaining.results.map((r) => r.webhook_id)).toEqual(['recent'])
	})

	it('returns 429 with Retry-After when RL_WEBHOOK rejects by IP or endpoint', async () => {
		const f = await seedFixture()
		const handleEvent = vi.fn().mockResolvedValue({ status: 'accepted' })
		const calls: string[] = []
		const counts = new Map<string, number>()
		const limiter: RateLimit = {
			async limit({ key }) {
				calls.push(key)
				const count = counts.get(key) ?? 0
				if (count >= 1) return { success: false }
				counts.set(key, count + 1)
				return { success: true }
			},
		}
		const rlEnv = { ...makeMockEnv(f.kek, handleEvent), RL_WEBHOOK: limiter }

		const req1 = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_rl_1',
			timestamp: nowSec,
			body: '{}',
		})
		const first = await handleWebhookRequest(
			new Request(req1, {
				headers: new Headers({
					...Object.fromEntries(req1.headers.entries()),
					'cf-connecting-ip': '203.0.113.88',
				}),
			}),
			rlEnv,
			{ nowMs },
		)
		expect(first?.status).toBe(202)
		expect(calls).toEqual([`ip:webhook:203.0.113.88`, `resource:webhook:${f.endpointId}`])

		// Second request from a different IP still hits the per-endpoint limit.
		const req2 = await makeSignedRequest({
			agentId: f.agentId,
			endpointId: f.endpointId,
			secret: f.secret,
			webhookId: 'msg_rl_2',
			timestamp: nowSec,
			body: '{}',
		})
		const second = await handleWebhookRequest(
			new Request(req2, {
				headers: new Headers({
					...Object.fromEntries(req2.headers.entries()),
					'cf-connecting-ip': '203.0.113.89',
				}),
			}),
			rlEnv,
			{ nowMs },
		)
		expect(second?.status).toBe(429)
		expect(second?.headers.get('retry-after')).toBe('60')
		expect(handleEvent).toHaveBeenCalledTimes(1)
	})
})
