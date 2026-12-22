import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import {
	createApi,
	getMcpConnectionsOp,
	mcpScopeForOperation,
	OperationError,
	type OperationDeps,
	type Principal,
} from '@hare/core'
import { createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { agents, agentVersions } from '@hare/data/schema'
import { parseDefinition } from '@hare/definition'
import { createMcpHandler } from 'agents/mcp/server'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createHareMcpServer } from '../src/lib/mcp.server'
import { readMcpConnectionsViaBinding } from '../src/lib/mcp-connections.server'

const db = createDb(env.DB)
const BASE = 'https://hare.test'
const MODEL = '@cf/test/mcp-connections-model'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

function makePrincipal(userId: string, scopes?: ReadonlySet<string>): Principal {
	return {
		user: { id: userId, name: 'Test User', email: `${userId}@example.test`, image: null },
		...(scopes ? { scopes } : {}),
		isPlatformAdmin: async () => false,
	}
}

async function seedFixture() {
	const id = crypto.randomUUID().slice(0, 8)
	const userId = `u_${id}`
	const orgId = `org_${id}`
	const agentId = `agent_${id}`
	const versionId = `agv_${id}`
	const now = new Date()

	await db.insert(user).values({
		id: userId,
		name: 'Connector',
		email: `${userId}@example.test`,
		emailVerified: true,
		createdAt: now,
		updatedAt: now,
	})
	await db.insert(organization).values({
		id: orgId,
		name: `Org ${id}`,
		slug: `org-${id}`,
		createdAt: now,
	})
	await db.insert(member).values({
		id: `mem_${id}`,
		organizationId: orgId,
		userId,
		role: 'member',
		createdAt: now,
	})
	await db.insert(agents).values({
		id: agentId,
		organizationId: orgId,
		name: 'Connector agent',
		templateId: 'assistant',
		templateVersion: 1,
		activeVersionId: versionId,
		status: 'active',
		createdBy: userId,
		createdAt: now,
	})
	await db.insert(agentVersions).values({
		id: versionId,
		agentId,
		number: 1,
		definition: parseDefinition({
			name: 'Connector agent',
			instructions: 'Be brief.',
			model: { id: MODEL },
			mcp: { servers: [{ name: 'pigeon', url: 'https://pigeon.example.com/mcp' }] },
		}),
		createdBy: userId,
		createdAt: now,
	})
	return { userId, orgId, agentId }
}

const readMcpConnections = () =>
	vi.fn().mockResolvedValue({
		// What the service binding returns: connection state without any sign-in URL.
		servers: [
			{
				name: 'pigeon',
				url: 'https://pigeon.example.com/mcp',
				state: 'authenticating',
				error: null,
			},
			{
				name: 'notes',
				url: 'https://notes.example.com/mcp',
				state: 'ready',
				error: null,
			},
		],
	})

function makeApi(options: {
	principal: Principal | null
	readMcpConnections?: ReturnType<typeof readMcpConnections>
}) {
	return createApi({
		db,
		mode: 'hosted',
		principal: async () => options.principal,
		readMcpConnections:
			options.readMcpConnections as unknown as OperationDeps['readMcpConnections'],
	})
}

const getConnections = (api: ReturnType<typeof createApi>, orgId: string, agentId: string) =>
	api.handle(new Request(`${BASE}/api/v1/orgs/${orgId}/agents/${agentId}/mcp-connections`))

describe('GET /api/v1/orgs/:orgId/agents/:agentId/mcp-connections', () => {
	it('requires authentication', async () => {
		const fx = await seedFixture()
		const read = readMcpConnections()
		const res = await getConnections(
			makeApi({ principal: null, readMcpConnections: read }),
			fx.orgId,
			fx.agentId,
		)
		expect(res.status).toBe(401)
		expect(read).not.toHaveBeenCalled()
	})

	it('enforces cross-org isolation', async () => {
		const orgA = await seedFixture()
		const orgB = await seedFixture()
		const read = readMcpConnections()
		const api = makeApi({ principal: makePrincipal(orgA.userId), readMcpConnections: read })

		// Member of org A reading org B's agent through org A's URL learns nothing.
		expect((await getConnections(api, orgA.orgId, orgB.agentId)).status).toBe(404)
		// And org B's URL refuses them outright.
		expect((await getConnections(api, orgB.orgId, orgB.agentId)).status).toBe(403)
		expect(read).not.toHaveBeenCalled()
	})

	it("returns the caller's own connection state, and nothing else", async () => {
		const fx = await seedFixture()
		const read = readMcpConnections()
		const res = await getConnections(
			makeApi({ principal: makePrincipal(fx.userId), readMcpConnections: read }),
			fx.orgId,
			fx.agentId,
		)
		expect(res.status).toBe(200)
		expect(await res.json()).toEqual({
			servers: [
				{
					name: 'pigeon',
					url: 'https://pigeon.example.com/mcp',
					state: 'authenticating',
					needsSignIn: true,
					error: null,
				},
				{
					name: 'notes',
					url: 'https://notes.example.com/mcp',
					state: 'ready',
					needsSignIn: false,
					error: null,
				},
			],
		})
		// The member comes from the session, never from the request.
		expect(read).toHaveBeenCalledWith({
			orgId: fx.orgId,
			agentId: fx.agentId,
			userId: fx.userId,
		})
	})

	it('maps a refused or missing agent instance to the operation error', async () => {
		const fx = await seedFixture()
		const read = vi
			.fn()
			.mockRejectedValue(new OperationError('FORBIDDEN', 'This agent is suspended.'))
		const res = await getConnections(
			makeApi({ principal: makePrincipal(fx.userId), readMcpConnections: read }),
			fx.orgId,
			fx.agentId,
		)
		expect(res.status).toBe(403)

		const unconfigured = makeApi({ principal: makePrincipal(fx.userId) })
		expect((await getConnections(unconfigured, fx.orgId, fx.agentId)).status).toBe(400)
	})
})

describe('getMcpConnections MCP tool', () => {
	it('registers with read scope, an outputSchema, and structuredContent', async () => {
		expect(mcpScopeForOperation(getMcpConnectionsOp)).toBe('hare:read')

		const fx = await seedFixture()
		const read = readMcpConnections()
		const handler = createMcpHandler(
			() =>
				createHareMcpServer({
					deps: {
						db,
						mode: 'hosted',
						readMcpConnections: read as unknown as OperationDeps['readMcpConnections'],
					},
					principal: makePrincipal(fx.userId, new Set(['hare:read'])),
				}),
			{ route: '/mcp', corsOptions: false },
		)
		const rpc = async (method: string, params?: Record<string, unknown>) => {
			const res = await handler.fetch(
				new Request(`${BASE}/mcp`, {
					method: 'POST',
					headers: {
						'content-type': 'application/json',
						accept: 'application/json, text/event-stream',
					},
					body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
				}),
			)
			const text = await res.text()
			const line = text.split('\n').find((l) => l.startsWith('data: '))
			return JSON.parse(line ? line.slice(6) : text) as {
				result?: {
					tools?: Array<{ name: string; outputSchema?: Record<string, unknown> }>
					isError?: boolean
					structuredContent?: unknown
				}
			}
		}

		const listed = await rpc('tools/list')
		const tool = listed.result?.tools?.find((t) => t.name === 'getMcpConnections')
		expect(tool).toBeDefined()
		expect(tool?.outputSchema).toMatchObject({
			type: 'object',
			properties: { servers: { type: 'array' } },
		})

		const called = await rpc('tools/call', {
			name: 'getMcpConnections',
			arguments: { orgId: fx.orgId, agentId: fx.agentId },
		})
		expect(called.result?.isError).toBeFalsy()
		expect(called.result?.structuredContent).toMatchObject({
			servers: [
				expect.objectContaining({ name: 'pigeon', needsSignIn: true }),
				expect.objectContaining({ name: 'notes', needsSignIn: false }),
			],
		})
		expect(read).toHaveBeenCalledWith({
			orgId: fx.orgId,
			agentId: fx.agentId,
			userId: fx.userId,
		})

		// A token without the scope cannot read connection state.
		const readOnly = createMcpHandler(
			() =>
				createHareMcpServer({
					deps: {
						db,
						mode: 'hosted',
						readMcpConnections: read as unknown as OperationDeps['readMcpConnections'],
					},
					principal: makePrincipal(fx.userId, new Set(['hare:write'])),
				}),
			{ route: '/mcp', corsOptions: false },
		)
		const res = await readOnly.fetch(
			new Request(`${BASE}/mcp`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					accept: 'application/json, text/event-stream',
				},
				body: JSON.stringify({
					jsonrpc: '2.0',
					id: 2,
					method: 'tools/call',
					params: {
						name: 'getMcpConnections',
						arguments: { orgId: fx.orgId, agentId: fx.agentId },
					},
				}),
			}),
		)
		const text = await res.text()
		const line = text.split('\n').find((l) => l.startsWith('data: '))
		const refused = JSON.parse(line ? line.slice(6) : text) as {
			result?: { isError?: boolean; content?: Array<{ text?: string }> }
		}
		expect(refused.result?.isError).toBe(true)
		expect(refused.result?.content?.[0]?.text).toContain('INSUFFICIENT_SCOPE')
	})
})

describe('readMcpConnectionsViaBinding RPC error mapping', () => {
	it('forwards results and maps RPC failures to operation errors', async () => {
		const binding = env.HARE_AGENTS as unknown as {
			getMcpConnections?: ReturnType<typeof vi.fn>
		}
		const original = binding.getMcpConnections
		const rpc = vi.fn()
		binding.getMcpConnections = rpc
		try {
			rpc.mockResolvedValueOnce({ ok: true, result: { servers: [] } })
			await expect(
				readMcpConnectionsViaBinding({ orgId: 'org-1', agentId: 'agent-1', userId: 'user-1' }),
			).resolves.toEqual({ servers: [] })

			rpc.mockResolvedValueOnce({ ok: false, status: 'NOT_FOUND', message: 'Agent not found.' })
			await expect(
				readMcpConnectionsViaBinding({ orgId: 'org-1', agentId: 'agent-1', userId: 'user-1' }),
			).rejects.toMatchObject({ status: 'NOT_FOUND', httpStatus: 404 })

			// An unexpected RPC failure stays a 500, never a 400.
			rpc.mockRejectedValueOnce(new Error('DO crashed'))
			await expect(
				readMcpConnectionsViaBinding({ orgId: 'org-1', agentId: 'agent-1', userId: 'user-1' }),
			).rejects.toThrow('DO crashed')
		} finally {
			if (original === undefined) delete binding.getMcpConnections
			else binding.getMcpConnections = original
		}
	})
})
