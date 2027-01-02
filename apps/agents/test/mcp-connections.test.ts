import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { encryptMcpHeaderSecret, mcpHeaderSecretAad } from '@hare/kit'
import { getAgentByName } from 'agents'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { definition, publish, seedAgent, seedBillingOrg, seedMember, serveFakes } from './helpers'
import { fakeMcpServer } from './mcp-server'
import type { HareChat as TestHareChat } from './worker'

const open = fakeMcpServer({ origin: 'https://open-mcp.test', toolName: 'open_ping' })
const secured = fakeMcpServer({
	origin: 'https://oauth-mcp.test',
	toolName: 'secure_ping',
	oauth: true,
})
const headerServer = fakeMcpServer({ origin: 'https://header-mcp.test', toolName: 'header_ping' })
const headerAltServer = fakeMcpServer({
	origin: 'https://header-alt-mcp.test',
	toolName: 'header_alt_ping',
})
serveFakes([open, secured, headerServer, headerAltServer])

const ORG = 'org-1'

function randomKek() {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	let binary = ''
	for (const byte of bytes) binary += String.fromCharCode(byte)
	return btoa(binary)
}

const MCP_KEK = randomKek()
const WEBHOOK_KEK = randomKek()
const OTHER_KEK = randomKek()

function setKeks(options: { mcp?: string; webhook?: string }) {
	const record = env as unknown as Record<string, unknown>
	if (options.mcp === undefined) delete record.MCP_SECRET_KEK
	else record.MCP_SECRET_KEK = options.mcp
	if (options.webhook === undefined) delete record.WEBHOOK_KEK
	else record.WEBHOOK_KEK = options.webhook
}

beforeAll(() => {
	setKeks({ mcp: MCP_KEK, webhook: WEBHOOK_KEK })
})

afterAll(() => {
	setKeks({})
})

beforeEach(() => {
	headerServer.requiredHeader = null
	headerServer.requestHeaders.length = 0
	headerAltServer.requiredHeader = null
	headerAltServer.requestHeaders.length = 0
})

/** Stores (or rotates) an encrypted MCP header secret row for an agent's server. */
async function storeMcpSecret(
	agentId: string,
	serverName: string,
	options: {
		headerName: string
		secret: string
		kek?: string
		updatedAt?: string
		corrupt?: boolean
	},
) {
	const { ciphertext, iv } = await encryptMcpHeaderSecret({
		kek: options.kek ?? MCP_KEK,
		plaintext: options.secret,
		aad: mcpHeaderSecretAad({ organizationId: ORG, agentId, serverName }),
	})
	const updatedAt = new Date(options.updatedAt ?? '2026-12-23T10:00:00.000Z').getTime()
	await env.DB.prepare(
		`insert into agent_mcp_server_secrets
		(agent_id, server_name, organization_id, header_name, ciphertext, iv, created_at, updated_at)
	 values (?, ?, ?, ?, ?, ?, ?, ?)
	 on conflict(agent_id, server_name) do update set
		organization_id = excluded.organization_id,
		header_name = excluded.header_name,
		ciphertext = excluded.ciphertext,
		iv = excluded.iv,
		updated_at = excluded.updated_at`,
	)
		.bind(
			agentId,
			serverName,
			ORG,
			options.headerName,
			options.corrupt ? 'corrupted-ciphertext' : ciphertext,
			iv,
			updatedAt,
			updatedAt,
		)
		.run()
}

async function clearMcpSecret(agentId: string, serverName: string) {
	await env.DB.prepare(
		'delete from agent_mcp_server_secrets where agent_id = ? and server_name = ?',
	)
		.bind(agentId, serverName)
		.run()
}

/** Captures console output so tests can assert secrets are never logged. */
function captureConsole(sink: string[]) {
	const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
	const spies = methods.map((method) =>
		vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
			sink.push(
				args
					.map((arg) =>
						arg instanceof Error
							? `${arg.message} ${arg.stack ?? ''}`
							: typeof arg === 'string'
								? arg
								: JSON.stringify(arg),
					)
					.join(' '),
			)
		}),
	)
	return () => {
		for (const spy of spies) spy.mockRestore()
	}
}

const mcp = (
	...servers: Array<{ name: string; url: string; transport?: 'auto' | 'sse' | 'streamable-http' }>
) => definition({ mcp: { servers } })

/** One member's own instance for an agent, the way the RPC handler reaches it. */
const agent = (agentId: string, userId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, userId),
	)

describe('HareChat MCP transport', () => {
	it('registers a server with its definition transport and re-registers when it changes', async () => {
		const agentId = await seedAgent(mcp({ name: 'open', url: open.url }))
		const stub = await agent(agentId, 'user-1')
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(await stub.mcpServerTransportsForTest()).toEqual({ open: 'auto' })

		// Explicit Streamable HTTP on the same server: re-registered with the new transport.
		await publish(agentId, mcp({ name: 'open', url: open.url, transport: 'streamable-http' }))
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(await stub.mcpServerTransportsForTest()).toEqual({ open: 'streamable-http' })
		expect(await stub.mcpServerIdsForTest()).toEqual(['open'])

		// SSE against a server that only speaks Streamable HTTP fails: the changed transport took effect.
		await publish(agentId, mcp({ name: 'open', url: open.url, transport: 'sse' }))
		const sse = (await stub.getMcpStatus())[0]
		expect(sse?.state).toBe('failed')
		expect(sse?.error).toBeTruthy()
		expect(await stub.mcpServerTransportsForTest()).toEqual({ open: 'sse' })
		expect(await stub.mcpServerIdsForTest()).toEqual(['open'])

		// Switching back re-registers and reconnects over Streamable HTTP.
		await publish(agentId, mcp({ name: 'open', url: open.url, transport: 'streamable-http' }))
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(await stub.mcpServerTransportsForTest()).toEqual({ open: 'streamable-http' })
	})
})

describe('HareChat MCP static header secrets', () => {
	it('sends the decrypted header secret to an MCP server that requires it', async () => {
		const secret = 'Bearer header-secret-one'
		headerServer.requiredHeader = { name: 'Authorization', value: secret }
		const agentId = await seedAgent(mcp({ name: 'protected', url: headerServer.url }))
		await storeMcpSecret(agentId, 'protected', { headerName: 'Authorization', secret })

		const stub = await agent(agentId, 'user-1')
		const status = await stub.getMcpStatus()
		expect(status).toMatchObject([{ name: 'protected', state: 'ready', error: null }])
		expect(headerServer.requestHeaders.at(-1)?.authorization).toBe(secret)
		expect(await stub.mcpServerIdsForTest()).toEqual(['protected'])

		// The database row holds ciphertext only, never the plaintext header value.
		const row = await env.DB.prepare(
			'select ciphertext from agent_mcp_server_secrets where agent_id = ? and server_name = ?',
		)
			.bind(agentId, 'protected')
			.first<{ ciphertext: string }>()
		expect(row?.ciphertext).toBeTruthy()
		expect(row?.ciphertext).not.toContain(secret)
	})

	it('re-registers when a secret is added, rotated, renamed, or cleared', async () => {
		const agentId = await seedAgent(mcp({ name: 'protected', url: headerServer.url }))
		const stub = await agent(agentId, 'user-1')

		// Starts unauthenticated and ready; configuring a secret re-registers it with the header.
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(headerServer.requestHeaders.at(-1)?.authorization).toBeUndefined()
		const beforeAdd = headerServer.requestHeaders.length
		const first = 'Bearer first-secret'
		headerServer.requiredHeader = { name: 'Authorization', value: first }
		await storeMcpSecret(agentId, 'protected', {
			headerName: 'Authorization',
			secret: first,
			updatedAt: '2026-12-23T10:00:00.000Z',
		})
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(headerServer.requestHeaders.length).toBeGreaterThan(beforeAdd)
		const beforeRotate = headerServer.requestHeaders.length
		expect(headerServer.requestHeaders.at(-1)?.authorization).toBe(first)

		// Rotate the secret with the same header name: re-registered with the new value.
		const second = 'Bearer second-secret'
		headerServer.requiredHeader = { name: 'Authorization', value: second }
		await storeMcpSecret(agentId, 'protected', {
			headerName: 'Authorization',
			secret: second,
			updatedAt: '2026-12-23T10:01:00.000Z',
		})
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(headerServer.requestHeaders.length).toBeGreaterThan(beforeRotate)
		expect(headerServer.requestHeaders.at(-1)?.authorization).toBe(second)

		// A newer updatedAt alone (same header and value) also forces a fresh registration.
		const beforeTimestampOnly = headerServer.requestHeaders.length
		await storeMcpSecret(agentId, 'protected', {
			headerName: 'Authorization',
			secret: second,
			updatedAt: '2026-12-23T10:02:00.000Z',
		})
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(headerServer.requestHeaders.length).toBeGreaterThan(beforeTimestampOnly)
		expect(headerServer.requestHeaders.at(-1)?.authorization).toBe(second)

		// Rotate the header name: the old header is gone and the new one carries the secret.
		const third = 'api-key-three'
		headerServer.requiredHeader = { name: 'X-Api-Key', value: third }
		await storeMcpSecret(agentId, 'protected', {
			headerName: 'X-Api-Key',
			secret: third,
			updatedAt: '2026-12-23T10:03:00.000Z',
		})
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		const rotatedHeaders = headerServer.requestHeaders.at(-1)
		expect(rotatedHeaders?.['x-api-key']).toBe(third)
		expect(rotatedHeaders?.authorization).toBeUndefined()

		// Clearing the secret re-registers without any configured header.
		headerServer.requiredHeader = null
		await clearMcpSecret(agentId, 'protected')
		const beforeClear = headerServer.requestHeaders.length
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(headerServer.requestHeaders.length).toBeGreaterThan(beforeClear)
		const clearedHeaders = headerServer.requestHeaders.at(-1)
		expect(clearedHeaders?.['x-api-key']).toBeUndefined()
		expect(clearedHeaders?.authorization).toBeUndefined()
		expect(await stub.mcpServerIdsForTest()).toEqual(['protected'])
	})

	it('reconciles URL and transport changes while preserving id, callbackHost, and transport.type', async () => {
		const secret = 'Bearer reconcile-secret'
		headerServer.requiredHeader = { name: 'Authorization', value: secret }
		headerAltServer.requiredHeader = { name: 'Authorization', value: secret }
		const agentId = await seedAgent(
			mcp({ name: 'protected', url: headerServer.url, transport: 'streamable-http' }),
		)
		await storeMcpSecret(agentId, 'protected', { headerName: 'Authorization', secret })
		const stub = await agent(agentId, 'user-1')
		const callbackUrl = `https://hare.test/agents/hare-chat/${connectInstanceName(agentId, 'user-1')}/callback`

		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(await stub.mcpServerRegistrationsForTest()).toEqual([
			{
				id: 'protected',
				name: 'protected',
				url: headerServer.url,
				callbackUrl,
				transportType: 'streamable-http',
			},
		])
		expect(headerServer.requestHeaders.at(-1)?.authorization).toBe(secret)

		// Change the URL: re-registered under the same id, callbackHost, and transport type, with the header.
		await publish(
			agentId,
			mcp({ name: 'protected', url: headerAltServer.url, transport: 'streamable-http' }),
		)
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(await stub.mcpServerRegistrationsForTest()).toEqual([
			{
				id: 'protected',
				name: 'protected',
				url: headerAltServer.url,
				callbackUrl,
				transportType: 'streamable-http',
			},
		])
		expect(headerAltServer.requestHeaders.at(-1)?.authorization).toBe(secret)

		// Change the transport type: same id and callbackHost, new transport type, header still sent.
		await publish(agentId, mcp({ name: 'protected', url: headerAltServer.url, transport: 'auto' }))
		expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
		expect(await stub.mcpServerRegistrationsForTest()).toEqual([
			{
				id: 'protected',
				name: 'protected',
				url: headerAltServer.url,
				callbackUrl,
				transportType: 'auto',
			},
		])
		expect(headerAltServer.requestHeaders.at(-1)?.authorization).toBe(secret)
	})

	it('falls back to WEBHOOK_KEK when MCP_SECRET_KEK is not configured', async () => {
		const secret = 'Bearer fallback-secret'
		headerServer.requiredHeader = { name: 'X-Api-Key', value: secret }
		setKeks({ webhook: WEBHOOK_KEK })
		try {
			const agentId = await seedAgent(mcp({ name: 'protected', url: headerServer.url }))
			await storeMcpSecret(agentId, 'protected', {
				headerName: 'X-Api-Key',
				secret,
				kek: WEBHOOK_KEK,
			})
			const stub = await agent(agentId, 'user-1')
			expect((await stub.getMcpStatus())[0]?.state).toBe('ready')
			expect(headerServer.requestHeaders.at(-1)?.['x-api-key']).toBe(secret)
		} finally {
			setKeks({ mcp: MCP_KEK, webhook: WEBHOOK_KEK })
		}
	})

	it('never logs or returns the plaintext secret when the server rejects it', async () => {
		const secret = 'Bearer rejected-secret-value'
		headerServer.requiredHeader = { name: 'Authorization', value: 'Bearer expected-other' }
		const agentId = await seedAgent(mcp({ name: 'protected', url: headerServer.url }))
		await storeMcpSecret(agentId, 'protected', { headerName: 'Authorization', secret })
		const stub = await agent(agentId, 'user-1')
		const logged: string[] = []
		const restore = captureConsole(logged)
		try {
			const status = await stub.getMcpStatus()
			expect(status[0]?.state).not.toBe('ready')
			expect(status[0]?.error).toBeTruthy()
			expect(JSON.stringify(status)).not.toContain(secret)
			expect(logged.join('\n')).not.toContain(secret)
			// The spy really saw the connection failure before checking it was redacted.
			expect(logged.join('\n')).toContain('MCP server protected')
			// The decrypted value really was sent; the server rejected it.
			expect(headerServer.requestHeaders.at(-1)?.authorization).toBe(secret)
		} finally {
			restore()
		}
	})

	it('handles missing KEK, invalid KEK, and decryption failures safely without leaking plaintext', async () => {
		const secret = 'Bearer decrypt-failure-secret'
		const cases = [
			{ name: 'missing both KEKs', mcp: undefined, webhook: undefined, kek: MCP_KEK },
			{ name: 'invalid MCP_SECRET_KEK', mcp: 'not-a-valid-kek', webhook: undefined, kek: MCP_KEK },
			{ name: 'wrong MCP_SECRET_KEK', mcp: OTHER_KEK, webhook: undefined, kek: MCP_KEK },
			{
				name: 'corrupted ciphertext',
				mcp: MCP_KEK,
				webhook: undefined,
				kek: MCP_KEK,
				corrupt: true,
			},
		] as const
		for (const testCase of cases) {
			setKeks({ mcp: testCase.mcp, webhook: testCase.webhook })
			headerServer.requiredHeader = { name: 'Authorization', value: secret }
			headerServer.requestHeaders.length = 0
			const name = 'protected'
			const agentId = await seedAgent(mcp({ name, url: headerServer.url }))
			await storeMcpSecret(agentId, name, {
				headerName: 'Authorization',
				secret,
				kek: testCase.kek,
				corrupt: 'corrupt' in testCase && testCase.corrupt,
			})
			const stub = await agent(agentId, 'user-1')
			const logged: string[] = []
			const restore = captureConsole(logged)
			try {
				const status = await stub.getMcpStatus()
				expect(status[0]?.state, testCase.name).not.toBe('ready')
				expect(JSON.stringify(status), testCase.name).not.toContain(secret)
				expect(logged.join('\n'), testCase.name).not.toContain(secret)
				expect(logged.join('\n'), testCase.name).toContain('MCP server protected')
			} finally {
				restore()
			}
		}
		setKeks({ mcp: MCP_KEK, webhook: WEBHOOK_KEK })
	})
})

describe('HareAgents.getMcpConnections Workers RPC', () => {
	it("reads the member's own connection to each server, without a token in the answer", async () => {
		const agentId = await seedAgent(
			mcp({ name: 'open', url: open.url }, { name: 'secure', url: secured.url }),
		)

		const res = await exports.default.getMcpConnections({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
		})

		expect(res.ok).toBe(true)
		if (!res.ok) return
		const byName = Object.fromEntries(res.result.servers.map((s) => [s.name, s]))
		expect(byName.open?.state).toBe('ready')
		expect(byName.secure?.state).toBe('authenticating')
		// Connection state only: no token, and no sign-in URL (that stays on the member's own socket).
		expect(Object.keys(byName.secure ?? {}).sort()).toEqual(['error', 'name', 'state', 'url'])
		expect(JSON.stringify(res.result)).not.toMatch(
			/access_token|refresh_token|client_secret|authorize/i,
		)
	})

	it('keeps members apart: each signs in for themselves', async () => {
		await seedMember({ orgId: 'org-1', userId: 'user-2', role: 'member' })
		const agentId = await seedAgent(mcp({ name: 'secure', url: secured.url }))

		const mine = await exports.default.getMcpConnections({
			orgId: 'org-1',
			agentId,
			userId: 'user-1',
		})
		const theirs = await exports.default.getMcpConnections({
			orgId: 'org-1',
			agentId,
			userId: 'user-2',
		})
		expect(mine.ok && theirs.ok).toBe(true)
		if (!mine.ok || !theirs.ok) return
		expect(mine.result.servers[0]?.state).toBe('authenticating')
		expect(theirs.result.servers[0]?.state).toBe('authenticating')
		// A separate instance per member: neither sees the other's stored server.
		expect(await (await agent(agentId, 'user-1')).mcpServerIdsForTest()).toEqual(['secure'])
		expect(await (await agent(agentId, 'user-2')).mcpServerIdsForTest()).toEqual(['secure'])

		// user-1 finishes the sign-in through the member's own callable; user-2's connection is untouched.
		const mine2 = await (await agent(agentId, 'user-1')).connectMcpServer('secure')
		const authUrl = new URL(mine2.authUrl ?? '')
		const callback = new URL(authUrl.searchParams.get('redirect_uri') ?? '')
		callback.searchParams.set('code', 'test-code')
		callback.searchParams.set('state', authUrl.searchParams.get('state') ?? '')
		expect((await exports.default.fetch(callback)).status).toBe(200)

		await vi.waitFor(
			async () => {
				const after = await exports.default.getMcpConnections({
					orgId: 'org-1',
					agentId,
					userId: 'user-1',
				})
				expect(after.ok && after.result.servers[0]?.state).toBe('ready')
			},
			{ timeout: 5000 },
		)
		const stillWaiting = await exports.default.getMcpConnections({
			orgId: 'org-1',
			agentId,
			userId: 'user-2',
		})
		expect(stillWaiting.ok && stillWaiting.result.servers[0]?.state).toBe('authenticating')

		// user-1 can refresh tools, disconnect, and sign out without affecting user-2 or removing the server.
		const refreshed = await (await agent(agentId, 'user-1')).refreshMcpTools('secure')
		expect(refreshed.name).toBe('secure')
		expect(refreshed.lastCheckedAt).toBeTruthy()

		const disconnected = await (await agent(agentId, 'user-1')).disconnectMcpServer('secure')
		expect(disconnected.state).toBe('disconnected')
		expect(disconnected.error).toBeNull()

		// The choice outlives later status reads, which would otherwise reconnect the server.
		const after = await (await agent(agentId, 'user-1')).getMcpStatus()
		expect(after.find((s) => s.name === 'secure')?.state).toBe('disconnected')

		const reconnected = await (await agent(agentId, 'user-1')).connectMcpServer('secure')
		expect(reconnected.state).not.toBe('disconnected')

		const signedOut = await (await agent(agentId, 'user-1')).signOutMcpServer('secure')
		expect(signedOut.name).toBe('secure')
	})

	it.each([
		['OAuth', false],
		['OpenID', true],
	])(
		'revokes a connected account, found by %s discovery, when its chat is destroyed',
		async (_, openIdOnly) => {
			const agentId = await seedAgent(mcp({ name: 'secure', url: secured.url }))
			await exports.default.getMcpConnections({ orgId: 'org-1', agentId, userId: 'user-1' })
			const { authUrl } = await (await agent(agentId, 'user-1')).connectMcpServer('secure')
			const authorize = new URL(authUrl ?? '')
			const callback = new URL(authorize.searchParams.get('redirect_uri') ?? '')
			callback.searchParams.set('code', 'test-code')
			callback.searchParams.set('state', authorize.searchParams.get('state') ?? '')
			expect((await exports.default.fetch(callback)).status).toBe(200)
			await vi.waitFor(
				async () => {
					const status = await (await agent(agentId, 'user-1')).getMcpStatus()
					expect(status[0]?.state).toBe('ready')
				},
				{ timeout: 5000 },
			)
			secured.revocations.length = 0
			secured.openIdOnly = openIdOnly

			const res = await exports.default.destroyInstances({ names: [`${agentId}.user-1`] })

			secured.openIdOnly = false
			expect(res).toEqual({ ok: true, result: { destroyed: 1 } })
			expect(secured.revocations).toEqual([
				{
					token: expect.stringMatching(/^refresh-/),
					token_type_hint: 'refresh_token',
					client_id: expect.stringMatching(/^client-/),
				},
			])
		},
	)

	it('enforces cross-org isolation, unknown agents, suspension, and a missing version', async () => {
		const orgA = await seedBillingOrg({ balance: 1_000_000 })
		const orgB = await seedBillingOrg({ balance: 1_000_000 })
		const agentB = await seedAgent(mcp({ name: 'open', url: open.url }), 'active', orgB)
		const suspended = await seedAgent(definition(), 'suspended', orgA)

		expect(
			await exports.default.getMcpConnections({ orgId: orgA, agentId: agentB, userId: 'user-1' }),
		).toEqual({ ok: false, status: 'NOT_FOUND', message: 'Agent not found.' })
		expect(
			await exports.default.getMcpConnections({
				orgId: orgA,
				agentId: 'agent-does-not-exist',
				userId: 'user-1',
			}),
		).toEqual({ ok: false, status: 'NOT_FOUND', message: 'Agent not found.' })
		expect(
			await exports.default.getMcpConnections({
				orgId: orgA,
				agentId: suspended,
				userId: 'user-1',
			}),
		).toEqual({ ok: false, status: 'FORBIDDEN', message: 'This agent is paused.' })
		expect(
			await exports.default.getMcpConnections({ orgId: '', agentId: agentB, userId: 'user-1' }),
		).toMatchObject({ ok: false, status: 'BAD_REQUEST' })

		// An agent with no saved version has no servers to report.
		const versionless = await seedAgent(definition(), 'active', orgA)
		await env.DB.prepare('update agents set active_version_id = null where id = ?')
			.bind(versionless)
			.run()
		expect(
			await exports.default.getMcpConnections({
				orgId: orgA,
				agentId: versionless,
				userId: 'user-1',
			}),
		).toEqual({ ok: false, status: 'BAD_REQUEST', message: 'This agent has no saved version.' })
	})

	it('cannot be reached over HTTP', async () => {
		for (const [path, init] of [
			['/internal/mcp-connections', {}],
			['/internal/mcp-connections', { method: 'POST' }],
			['/mcp-connections', { method: 'POST' }],
		] as const) {
			const res = await exports.default.fetch(`https://hare-agents.test${path}`, {
				...init,
				headers: { 'content-type': 'application/json' },
				body: init.method === 'POST' ? JSON.stringify({ orgId: 'org-1' }) : undefined,
			})
			expect(res.status).toBe(404)
		}
	})
})
