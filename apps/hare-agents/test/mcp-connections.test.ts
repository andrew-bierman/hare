import { env, exports } from 'cloudflare:workers'
import { connectInstanceName } from '@hare/data/connect'
import { getAgentByName } from 'agents'
import { describe, expect, it, vi } from 'vitest'
import { definition, publish, seedAgent, seedBillingOrg, serveFakes } from './helpers'
import { fakeMcpServer } from './mcp-server'
import type { HareChat as TestHareChat } from './worker'

const open = fakeMcpServer({ origin: 'https://open-mcp.test', toolName: 'open_ping' })
const secured = fakeMcpServer({
	origin: 'https://oauth-mcp.test',
	toolName: 'secure_ping',
	oauth: true,
})
serveFakes([open, secured])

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
	})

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
		).toEqual({ ok: false, status: 'FORBIDDEN', message: 'This agent is suspended.' })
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
