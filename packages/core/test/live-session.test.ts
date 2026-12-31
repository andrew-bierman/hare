// Ephemeral live session & WebRTC SDP relay endpoint tests against real D1 (miniflare).
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions, orgBilling } from '@hare/data/schema'
import { beforeAll, describe, expect, it } from 'vitest'
import { createApi } from '../src'

const db = createDb(env.DB)
const KEK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

async function seed(options: {
	voiceMode?: 'pipeline' | 'live' | 'dual'
	liveModel?: string
	voiceEnabled?: boolean
	orgVoiceEnabled?: boolean
	provider?: 'openai' | 'google' | null
	allowWebRtc?: boolean
}) {
	const id = crypto.randomUUID()
	const [userId, orgId, agentId, versionId] = [
		`user-${id}`,
		`org-${id}`,
		`agent-${id}`,
		`ver-${id}`,
	]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'L', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role: 'owner', createdAt: now })
	await db.insert(orgBilling).values({
		organizationId: orgId,
		voiceEnabled: options.orgVoiceEnabled ?? true,
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'LiveBot',
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: versionId,
		createdBy: userId,
	})
	await db.insert(agentVersions).values({
		id: versionId,
		agentId,
		number: 1,
		createdBy: userId,
		definition: {
			name: 'LiveBot',
			model: {
				id: '@cf/deepseek-ai/deepseek-v4.1-flash-1214',
				fallbackId: '@cf/google/gemma-4-26b-a4b-it',
			},
			instructions: 'Speak concisely.',
			voice: {
				enabled: options.voiceEnabled ?? true,
				mode: options.voiceMode ?? 'live',
				live: {
					model: options.liveModel ?? 'openai/gpt-realtime',
					speaker: 'alloy',
					ephemeral: {
						allowWebRtc: options.allowWebRtc ?? true,
					},
				},
			},
		},
	})
	if (options.provider) {
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: options.provider,
			plaintext: options.provider === 'openai' ? 'sk-test-key' : 'AIza-test-key',
			kek: KEK,
		})
	}
	return { userId, orgId, agentId }
}

function makeApi(options: {
	userId: string
	orgId: string
	kek?: { byokKek: string } | { webhookKek: string }
	liveFetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
}) {
	return createApi({
		db,
		mode: 'hosted',
		...(options.kek ?? { byokKek: KEK }),
		liveFetch: options.liveFetch,
		signConnectToken: async ({ agentId }) => ({
			token: 'hare-connect-tok',
			agent: 'hare-chat',
			name: agentId,
		}),
		principal: async () => ({
			user: { id: options.userId, name: 'L', email: 'l@example.test', image: null },
			activeOrganizationId: options.orgId,
			isPlatformAdmin: async () => false,
		}),
	})
}

describe('POST /agents/:agentId/live/session', () => {
	it('mints an OpenAI Realtime ephemeral client secret for native & ESP32 clients', async () => {
		const { userId, orgId, agentId } = await seed({
			voiceMode: 'dual',
			liveModel: 'openai/gpt-realtime',
			provider: 'openai',
		})
		const api = makeApi({
			userId,
			orgId,
			liveFetch: async (url, init) => {
				expect(String(url)).toBe('https://api.openai.com/v1/realtime/client_secrets')
				expect((init?.headers as Record<string, string>).authorization).toBe('Bearer sk-test-key')
				return Response.json({ value: 'ek_ephemeral_123', expires_at: 1700000000 })
			},
		})
		const res = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(res.status).toBe(200)
		const body = await res.json()
		expect(body).toEqual({
			transport: 'ephemeral',
			provider: 'openai',
			model: 'openai/gpt-realtime',
			voice: 'alloy',
			clientSecret: 'ek_ephemeral_123',
			expiresAt: 1700000000,
			wsUrl: 'wss://api.openai.com/v1/realtime?model=gpt-realtime',
			mode: 'dual',
		})
	})

	it('exchanges WebRTC SDP offer with OpenAI Realtime /realtime/calls', async () => {
		const { userId, orgId, agentId } = await seed({
			voiceMode: 'live',
			liveModel: 'openai/gpt-realtime',
			provider: 'openai',
		})
		const api = makeApi({
			userId,
			orgId,
			liveFetch: async (url, init) => {
				expect(String(url)).toBe('https://api.openai.com/v1/realtime/calls')
				expect(init?.body).toBeInstanceOf(FormData)
				return new Response('v=0\r\ns=answer-sdp', { status: 201 })
			},
		})
		const res = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sdp: 'v=0\r\ns=offer-sdp' }),
			}),
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			transport: 'webrtc',
			provider: 'openai',
			model: 'openai/gpt-realtime',
			voice: 'alloy',
			sdp: 'v=0\r\ns=answer-sdp',
			mode: 'live',
		})
	})

	it('issues a Hare WebSocket connect token for Gemini Live without leaking the Google key', async () => {
		const { userId, orgId, agentId } = await seed({
			voiceMode: 'live',
			liveModel: 'google/gemini-2.5-flash-native-audio-preview-12-2025',
			provider: 'google',
		})
		const api = makeApi({ userId, orgId })
		const res = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(res.status).toBe(200)
		const body = (await res.json()) as Record<string, unknown>
		expect(body.transport).toBe('hare-websocket')
		expect(body.provider).toBe('google')
		expect(body.token).toBe('hare-connect-tok')
		expect(JSON.stringify(body)).not.toContain('AIza-test-key')
	})

	it('fails closed when BYOK key is missing or voice is disabled', async () => {
		const missingKey = await seed({ voiceMode: 'live', provider: null })
		const api1 = makeApi({ userId: missingKey.userId, orgId: missingKey.orgId })
		const res1 = await api1.fetch(
			new Request(`http://localhost/api/v1/agents/${missingKey.agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(res1.status).toBe(400)

		const disabled = await seed({ voiceMode: 'live', orgVoiceEnabled: false, provider: 'openai' })
		const api2 = makeApi({ userId: disabled.userId, orgId: disabled.orgId })
		const res2 = await api2.fetch(
			new Request(`http://localhost/api/v1/agents/${disabled.agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(res2.status).toBe(403)
	})

	it('forces hare-websocket and refuses SDP when ephemeral.allowWebRtc is false', async () => {
		const { userId, orgId, agentId } = await seed({
			voiceMode: 'live',
			liveModel: 'openai/gpt-realtime',
			provider: 'openai',
			allowWebRtc: false,
		})
		const api = makeApi({ userId, orgId })
		const wsRes = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(wsRes.status).toBe(200)
		expect(((await wsRes.json()) as Record<string, unknown>).transport).toBe('hare-websocket')

		const sdpRes = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ sdp: 'v=0\r\ns=offer' }),
			}),
		)
		expect(sdpRes.status).toBe(403)
	})

	it('reads the provider key where only WEBHOOK_KEK is set, as production does', async () => {
		const { userId, orgId, agentId } = await seed({
			liveModel: 'google/gemini-live-1',
			provider: 'google',
		})
		const api = makeApi({ userId, orgId, kek: { webhookKek: KEK } })
		const res = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(res.status).toBe(200)
	})

	it('loads agent, org billing, membership, and active version in a single joined D1 query', async () => {
		const { userId, orgId, agentId } = await seed({
			voiceMode: 'live',
			liveModel: 'google/gemini-2.5-flash-native-audio-preview-12-2025',
			provider: 'google',
		})
		const queries: string[] = []
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'prepare') {
					return (sql: string) => {
						queries.push(sql)
						return target.prepare(sql)
					}
				}
				const value = Reflect.get(target, prop, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const api = createApi({
			db: createDb(wrappedD1),
			mode: 'hosted',
			byokKek: KEK,
			signConnectToken: async ({ agentId: id }) => ({
				token: 'hare-connect-tok',
				agent: 'hare-chat',
				name: id,
			}),
			principal: async () => ({
				user: { id: userId, name: 'L', email: 'l@example.test', image: null },
				activeOrganizationId: orgId,
				isPlatformAdmin: async () => false,
			}),
		})
		const res = await api.fetch(
			new Request(`http://localhost/api/v1/agents/${agentId}/live/session`, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({}),
			}),
		)
		expect(res.status).toBe(200)
		// 1 joined query for agents + org_billing + member + agent_versions, plus 1 for org_provider_keys.
		expect(queries).toHaveLength(2)
		expect(queries[0]).toContain('member')
		expect(queries[0]).toContain('agent_versions')
		expect(queries[1]).toContain('org_provider_keys')
	})
})
