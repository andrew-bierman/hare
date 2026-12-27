import { applyD1Migrations } from 'cloudflare:test'
import { env, exports } from 'cloudflare:workers'
import { CONNECT_AUDIENCE, type ConnectClaims, connectInstanceName } from '@hare/data/connect'
import { readUIMessageStream, type UIMessage, type UIMessageChunk } from 'ai'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { afterAll, beforeAll, expect, vi } from 'vitest'

export const ORIGIN = 'https://hare.test'

let signingKey: Promise<{ kid: string; privateKey: CryptoKey }> | undefined

/** An Ed25519 key in the jwks table, stored the way the Better Auth jwt plugin stores it. */
function key() {
	signingKey ??= (async () => {
		await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
		const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' })
		const kid = crypto.randomUUID()
		await env.DB.prepare(
			'insert into jwks (id, public_key, private_key, created_at) values (?, ?, ?, ?)',
		)
			.bind(kid, JSON.stringify(await exportJWK(publicKey)), 'unused', Date.now())
			.run()
		return { kid, privateKey }
	})()
	return signingKey
}

export async function connectToken(
	overrides: Partial<ConnectClaims> & { iss?: string; aud?: string; exp?: number } = {},
	signWith?: CryptoKey,
) {
	const { kid, privateKey } = await key()
	const { iss = ORIGIN, aud = CONNECT_AUDIENCE, exp, ...claims } = overrides
	const jwt = new SignJWT({
		sub: 'user-1',
		oid: 'org-1',
		aid: 'agent-1',
		cls: 'hare-chat',
		do: connectInstanceName('agent-1', 'user-1'),
		...claims,
	})
		.setProtectedHeader({ alg: 'EdDSA', kid })
		.setIssuedAt()
		.setIssuer(iss)
		.setAudience(aud)
		.setExpirationTime(exp ?? '5m')
	return jwt.sign(signWith ?? privateKey)
}

const ORG = 'org-1'
/** The user every helper connects as; an owner of each org these helpers seed. */
const USER = 'user-1'
let seeded: Promise<void> | undefined

/** The user row (kept when it exists) and their membership of the org, replacing any earlier role. */
function memberStatements(options: { orgId: string; userId: string; role: 'owner' | 'member' }) {
	const now = Date.now()
	return [
		env.DB.prepare(
			'insert or ignore into user (id, name, email, email_verified, created_at, updated_at) values (?, ?, ?, 1, ?, ?)',
		).bind(options.userId, options.userId, `${options.userId}@test.local`, now, now),
		env.DB.prepare(
			'insert or replace into member (id, organization_id, user_id, role, created_at) values (?, ?, ?, ?, ?)',
		).bind(
			`mem-${options.orgId}-${options.userId}`,
			options.orgId,
			options.userId,
			options.role,
			now,
		),
	]
}

/** Makes the user a member of the org, creating the user when needed. */
export async function seedMember(options: {
	orgId: string
	userId: string
	role: 'owner' | 'member'
}) {
	await env.DB.batch(memberStatements(options))
}

/** The org with user-1 as its owner, its billing row, and the model catalog the chat tests use. */
export function seedOrg() {
	seeded ??= (async () => {
		await key()
		await env.DB.batch([
			env.DB.prepare(
				'insert or ignore into organization (id, name, slug, created_at) values (?, ?, ?, ?)',
			).bind(ORG, 'Org', 'org', Date.now()),
			env.DB.prepare('insert or ignore into org_billing (organization_id) values (?)').bind(ORG),
			...memberStatements({ orgId: ORG, userId: USER, role: 'owner' }),
			...grantStatements(ORG, 1_000_000_000),
			...VOICE_CATALOG.map((m) =>
				env.DB.prepare(
					`insert or ignore into model_catalog (id, kind, source, label, price, fetched_at)
					values (?, ?, 'workers-ai', ?, ?, ?)`,
				).bind(m.id, m.kind, m.id, JSON.stringify(m.price), Date.now()),
			),
			...CATALOG.map((m) =>
				env.DB.prepare(
					`insert or ignore into model_catalog (id, kind, source, label, price, function_calling, efforts, fetched_at)
					values (?, 'chat', 'workers-ai', ?, ?, 1, ?, ?)`,
				).bind(
					m.id,
					m.id.split('/').at(-1)!,
					JSON.stringify({ input: 100_000, cachedInput: 10_000, output: 400_000 }),
					JSON.stringify(m.efforts),
					Date.now(),
				),
			),
		])
	})()
	return seeded
}

/** A grant entry and the balance move it makes, as the ledger writes them. */
function grantStatements(orgId: string, microUsd: number) {
	const id = crypto.randomUUID()
	return [
		env.DB.prepare(
			"insert into ledger_entries (id, organization_id, kind, micro_usd, ref) values (?, ?, 'grant', ?, ?)",
		).bind(id, orgId, microUsd, `grant:${id}`),
		env.DB.prepare(
			'update org_billing set balance_micro_usd = balance_micro_usd + ? where organization_id = ?',
		).bind(microUsd, orgId),
	]
}

/** A new org owned by user-1 with its own billing row and balance, for tests that change billing state. */
export async function seedBillingOrg(options: { balance: number; dailyCap?: number | null }) {
	await seedOrg()
	const orgId = `org-${crypto.randomUUID()}`
	await env.DB.batch([
		env.DB.prepare(
			'insert into organization (id, name, slug, created_at) values (?, ?, ?, ?)',
		).bind(orgId, 'Billing org', orgId, Date.now()),
		env.DB.prepare(
			'insert into org_billing (organization_id, daily_cap_micro_usd) values (?, ?)',
		).bind(orgId, options.dailyCap ?? null),
		...memberStatements({ orgId, userId: USER, role: 'owner' }),
		...(options.balance > 0 ? grantStatements(orgId, options.balance) : []),
	])
	return orgId
}

/** The org's ledger entries, oldest first, and its cached balance. */
export async function ledgerOf(orgId: string) {
	const { results } = await env.DB.prepare(
		'select kind, micro_usd as microUsd, base_micro_usd as baseMicroUsd, meter, model, fallback, turn_id as turnId, step, qty, ref from ledger_entries where organization_id = ? order by at, rowid',
	)
		.bind(orgId)
		.all<{
			kind: string
			microUsd: number
			baseMicroUsd: number | null
			meter: string | null
			model: string | null
			fallback: number
			turnId: string | null
			step: number | null
			qty: string | null
			ref: string
		}>()
	const balance = await env.DB.prepare(
		'select balance_micro_usd as b from org_billing where organization_id = ?',
	)
		.bind(orgId)
		.first<number>('b')
	return {
		entries: results,
		charges: results.filter((e) => e.kind === 'charge'),
		balance: balance!,
	}
}

/** The default STT and TTS models at their catalog prices (integer micro-USD per the catalog's unit). */
const VOICE_CATALOG = [
	{ id: '@cf/deepgram/flux', kind: 'stt', price: { 'per audio minute (websocket)': 7_700 } },
	{ id: '@cf/deepgram/aura-1', kind: 'tts', price: { 'per 1k characters': 15_000 } },
] as const

/** Chat models in the test catalog. */
export const CATALOG = [
	{ id: '@cf/test/thinker', efforts: ['none', 'low', 'high'] },
	{ id: '@cf/test/deep', efforts: ['low', 'medium', 'high', 'max'] },
	{ id: '@cf/test/plain', efforts: [] },
	{ id: '@cf/test/fallback', efforts: [] },
] as const

/** A valid definition input over the defaults. */
export function definition(
	overrides: { model?: Record<string, unknown> } & Record<string, unknown> = {},
) {
	const { model, ...rest } = overrides
	return {
		name: 'Test agent',
		instructions: 'Be brief.',
		model: { id: '@cf/test/plain', fallbackId: '@cf/test/fallback', ...model },
		...rest,
	}
}

/** Saves a new immutable version and points the agent at it. */
export async function publish(agentId: string, def: unknown) {
	const [{ n }] = (
		await env.DB.prepare(
			'select coalesce(max(number), 0) + 1 as n from agent_versions where agent_id = ?',
		)
			.bind(agentId)
			.all<{ n: number }>()
	).results as [{ n: number }]
	const id = `${agentId}-v${n}`
	await env.DB.batch([
		env.DB.prepare(
			'insert into agent_versions (id, agent_id, number, definition) values (?, ?, ?, ?)',
		).bind(id, agentId, n, JSON.stringify(def)),
		env.DB.prepare('update agents set active_version_id = ? where id = ?').bind(id, agentId),
	])
	return id
}

/** A new agent in org-1 with one version; each gets its own HareChat instance. */
export async function seedAgent(
	def: unknown = definition(),
	status: 'active' | 'suspended' = 'active',
	orgId = ORG,
) {
	await seedOrg()
	const agentId = `agent-${crypto.randomUUID()}`
	await env.DB.prepare(
		'insert into agents (id, organization_id, name, template_id, status) values (?, ?, ?, ?, ?)',
	)
		.bind(agentId, orgId, 'Test agent', 'assistant', status)
		.run()
	await publish(agentId, def)
	return agentId
}

export type Frame = Record<string, unknown>

/** One frame on the socket, in the order it crossed: `out` from the client, `in` from the agent. */
export type LoggedFrame = { dir: 'in' | 'out'; frame: Frame }

/**
 * An open, accepted socket to the agent's HareChat for `userId`, recording its JSON frames (`frames`) and
 * both directions in order (`log`). `closed` settles with the close code once the agent closes it.
 */
export async function connectAs(options: {
	agentId: string
	userId: string
	params?: Record<string, string>
}) {
	const name = connectInstanceName(options.agentId, options.userId)
	// The token names the agent's own org, as hare-web mints it.
	const oid = await env.DB.prepare('select organization_id as o from agents where id = ?')
		.bind(options.agentId)
		.first<string>('o')
	const token = await connectToken({
		aid: options.agentId,
		sub: options.userId,
		do: name,
		...(oid && { oid }),
	})
	const res = await exports.default.fetch(
		`https://hare-agents.test/agents/hare-chat/${name}?${new URLSearchParams({ hare_token: token, ...options.params })}`,
		{ headers: { Upgrade: 'websocket', Origin: ORIGIN } },
	)
	const ws = res.webSocket as WebSocket
	const frames: Frame[] = []
	const log: LoggedFrame[] = []
	ws.addEventListener('message', (e) => {
		if (typeof e.data !== 'string') return
		const frame = JSON.parse(e.data) as Frame
		frames.push(frame)
		log.push({ dir: 'in', frame })
	})
	const closed = new Promise<{ code: number; reason: string }>((resolve) => {
		ws.addEventListener('close', (e) => resolve({ code: e.code, reason: e.reason }))
	})
	const send = ws.send.bind(ws)
	ws.send = (data: string) => {
		if (typeof data === 'string') log.push({ dir: 'out', frame: JSON.parse(data) as Frame })
		send(data)
	}
	ws.accept()
	return { ws, frames, log, name, closed }
}

/** `connectAs` for user-1, the member most tests act as. */
export const connect = (agentId: string, params: Record<string, string> = {}) =>
	connectAs({ agentId, userId: USER, params })

/** Sends a chat message the way the stock chat hook does; returns the request and message ids. */
export function sendChat(ws: WebSocket, text: string) {
	const request = crypto.randomUUID()
	const message = crypto.randomUUID()
	ws.send(
		JSON.stringify({
			type: 'cf_agent_use_chat_request',
			id: request,
			init: {
				method: 'POST',
				body: JSON.stringify({
					messages: [{ id: message, role: 'user', parts: [{ type: 'text', text }] }],
				}),
			},
		}),
	)
	return { request, message }
}

const responses = (frames: Frame[], id: string) =>
	frames.filter((f) => f.type === 'cf_agent_use_chat_response' && f.id === id)

/** Index of a request's last frame once its stream is done. */
export async function done(frames: Frame[], id: string) {
	await vi.waitFor(() => expect(responses(frames, id).some((f) => f.done)).toBe(true), {
		timeout: 5000,
	})
	return frames.findIndex((f) => f.type === 'cf_agent_use_chat_response' && f.id === id && f.done)
}

/** Text streamed for one request, once done. */
export async function streamedText(frames: Frame[], id: string) {
	await done(frames, id)
	return responses(frames, id)
		.flatMap((f) => {
			if (typeof f.body !== 'string' || !f.body) return []
			const chunk = JSON.parse(f.body) as { type?: string; delta?: string }
			return chunk.type === 'text-delta' && chunk.delta ? [chunk.delta] : []
		})
		.join('')
}

/** Calls a callable over the socket, as the app does. */
export function call<T = unknown>(ws: WebSocket, method: string, args: unknown[] = []) {
	const id = crypto.randomUUID()
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`${method} timed out`)), 5000)
		const onMessage = (e: MessageEvent) => {
			if (typeof e.data !== 'string') return
			const frame = JSON.parse(e.data) as Frame
			if (frame.type !== 'rpc' || frame.id !== id) return
			clearTimeout(timer)
			ws.removeEventListener('message', onMessage)
			if (frame.success) resolve(frame.result as T)
			else reject(new Error(String(frame.error)))
		}
		ws.addEventListener('message', onMessage)
		ws.send(JSON.stringify({ type: 'rpc', id, method, args }))
	})
}

/** Sends one message on a fresh socket and returns the reply text. */
export async function ask(agentId: string, text: string) {
	const { ws, frames } = await connect(agentId)
	const reply = await streamedText(frames, sendChat(ws, text).request)
	ws.close()
	return reply
}

/**
 * Answers the agent's fetches to each server's origin with that server, for the current test file. The
 * agent and the tests share one isolate, so the agent's outbound fetches reach the stand-in too.
 */
export function serveFakes(
	servers: Array<{ origin: string; fetch(request: Request): Promise<Response> }>,
) {
	let spy: ReturnType<typeof vi.spyOn> | undefined
	beforeAll(() => {
		const realFetch = globalThis.fetch
		spy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
				const url = input instanceof Request ? input.url : String(input)
				const fake = servers.find((s) => s.origin === new URL(url).origin)
				return fake ? fake.fetch(new Request(input, init)) : realFetch(input, init)
			})
	})
	afterAll(() => spy?.mockRestore())
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const ID_KEYS = new Set(['id', 'messageId', 'toolCallId'])
const ISO_TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g
const FIXED_TIME = 1_800_000_000_000

/** Maps every value in a JSON tree, depth first; `key` is the property it sits under. */
function mapJson(
	value: unknown,
	fn: (v: unknown, key?: string) => unknown,
	key?: string,
	mapKey: (k: string) => string = (k) => k,
): unknown {
	if (Array.isArray(value)) return value.map((v) => mapJson(v, fn, key, mapKey))
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([k, v]) => [mapKey(k), mapJson(v, fn, k, mapKey)]),
		)
	return fn(value, key)
}

/**
 * The message each chat request streamed, built from its `cf_agent_use_chat_response` bodies by the AI
 * SDK's own reducer (`readUIMessageStream`, as `useAgentChat` does), keyed by request id.
 */
async function replies(log: readonly LoggedFrame[]) {
	const chunks = new Map<string, UIMessageChunk[]>()
	for (const { dir, frame } of log) {
		if (dir !== 'in' || frame.type !== 'cf_agent_use_chat_response' || frame.error) continue
		const body = typeof frame.body === 'string' ? frame.body.trim() : ''
		if (!body) continue
		const id = String(frame.id)
		chunks.set(id, [...(chunks.get(id) ?? []), JSON.parse(body) as UIMessageChunk])
	}
	const out: Array<{ request: string; message: UIMessage }> = []
	for (const [request, list] of chunks) {
		const stream = new ReadableStream<UIMessageChunk>({
			start(controller) {
				for (const chunk of list) controller.enqueue(chunk)
				controller.close()
			},
		})
		let last: UIMessage | undefined
		for await (const message of readUIMessageStream({ stream })) last = message
		if (last) out.push({ request, message: last })
	}
	return out
}

/**
 * A client protocol fixture (`docs/revamp/05-client-protocol.md`): the frames of one socket in order, and
 * the message each request streamed. Random ids become `id-NN` in order of appearance, and times a fixed
 * value, so a re-recording only differs when the protocol does. Frame bodies stay JSON strings, as sent.
 */
export async function protocolFixture(scenario: string, log: readonly LoggedFrame[]) {
	return normalizeFixture({ scenario, agents: '0.37.1', frames: log, replies: await replies(log) })
}

/** What a fixture holds: one socket's frames and the message each request streamed. */
export type ProtocolFixture = {
	scenario: string
	agents: string
	frames: readonly LoggedFrame[]
	replies: Array<{ request: string; message: UIMessage }>
}

/**
 * Every frame shape in a fixture: direction, frame type and keys, and for chat chunks the chunk type and
 * keys. A frame or chunk the agent sends that no recorded fixture has means the protocol moved.
 */
export function frameShapes(fixture: Pick<ProtocolFixture, 'frames'>) {
	const shapes = new Set<string>()
	const keys = (o: object) => Object.keys(o).sort().join(',')
	for (const { dir, frame } of fixture.frames) {
		shapes.add(`${dir} ${String(frame.type)} {${keys(frame)}}`)
		if (frame.type !== 'cf_agent_use_chat_response' || frame.error) continue
		const body = typeof frame.body === 'string' ? frame.body.trim() : ''
		if (!body) continue
		const chunk = JSON.parse(body) as Record<string, unknown>
		shapes.add(`chunk ${String(chunk.type)} {${keys(chunk)}}`)
	}
	return shapes
}

/** Replays a fixture's frames through the AI SDK reducer, as `protocolFixture` did when it was recorded. */
export const fixtureReplies = (fixture: Pick<ProtocolFixture, 'frames'>) => replies(fixture.frames)

function normalizeFixture(raw: ProtocolFixture) {
	// Bodies are parsed for the rewrite and encoded again after it.
	const parsed = mapJson(raw, (v, key) => {
		if (key !== 'body' || typeof v !== 'string' || !v.trim()) return v
		try {
			return { __body: JSON.parse(v) as unknown }
		} catch {
			return v
		}
	})
	const ids: string[] = []
	const add = (id: string) => {
		if (!ids.includes(id)) ids.push(id)
	}
	mapJson(parsed, (v, key) => {
		if (typeof v !== 'string') return v
		for (const match of v.match(UUID) ?? []) add(match)
		if (key && ID_KEYS.has(key) && v.length >= 8 && !/^id-\d+$/.test(v)) add(v)
		return v
	})
	const placeholders = new Map(ids.map((id, i) => [id, `id-${String(i + 1).padStart(2, '0')}`]))
	const longestFirst = [...ids].sort((a, b) => b.length - a.length)
	const rename = (v: string) => {
		let s = v.replace(ISO_TIME, new Date(FIXED_TIME).toISOString())
		for (const id of longestFirst) s = s.split(id).join(placeholders.get(id))
		return s
	}
	const normalized = mapJson(
		parsed,
		(v) => {
			if (typeof v === 'number' && v > 1_600_000_000_000 && v < 2_500_000_000_000) return FIXED_TIME
			return typeof v === 'string' ? rename(v) : v
		},
		undefined,
		rename,
	)
	const encoded = (function encode(value: unknown): unknown {
		if (Array.isArray(value)) return value.map(encode)
		if (value && typeof value === 'object') {
			if ('__body' in value) return JSON.stringify(value.__body)
			return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, encode(v)]))
		}
		return value
	})(normalized)
	return `${JSON.stringify(encoded, null, '\t')}\n`
}

/** An agent's ledger charges, oldest first. */
export async function chargesOf(agentId: string) {
	const { results } = await env.DB.prepare(
		"select micro_usd as microUsd, base_micro_usd as baseMicroUsd, meter, model, fallback, turn_id as turnId, parent_agent_id as parentAgentId, user_id as userId, qty from ledger_entries where agent_id = ? and kind = 'charge' order by at, rowid",
	)
		.bind(agentId)
		.all<{
			microUsd: number
			baseMicroUsd: number
			meter: string
			model: string | null
			fallback: number
			turnId: string | null
			parentAgentId: string | null
			userId: string | null
			qty: string | null
		}>()
	return results
}
