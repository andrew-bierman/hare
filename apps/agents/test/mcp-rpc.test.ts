import { connectInstanceName } from '@hare/data/connect'
import type { McpServerStatus } from '@hare/definition'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mcpToolRefusalReason, readMcpConnections } from '../src/mcp'

function mcpStatus(overrides: Partial<McpServerStatus> = {}): McpServerStatus {
	return {
		name: 'github',
		url: 'https://mcp.example',
		state: 'ready',
		authUrl: null,
		error: null,
		...overrides,
	}
}

const { createDbMock, loadAgentTurnMock } = vi.hoisted(() => ({
	createDbMock: vi.fn(() => ({})),
	loadAgentTurnMock: vi.fn(),
}))

vi.mock('@hare/data', () => ({
	createDb: createDbMock,
	loadAgentTurn: loadAgentTurnMock,
}))

function makeEnv(getMcpStatus = vi.fn()) {
	const idFromName = vi.fn((name: string) => ({ name }))
	const get = vi.fn(() => ({ getMcpStatus }))
	const env = {
		DB: {},
		HareChat: { idFromName, get },
	} as unknown as Env
	return { env, idFromName, getMcpStatus }
}

const VALID_OWNER = { orgId: 'org_1', agentId: 'agent_1', userId: 'user_1' }

const VALID_AGENT = {
	id: 'agent_1',
	organizationId: 'org_1',
	blocked: null,
	versionId: 'ver_1',
	versionNumber: 1,
}

describe('mcpToolRefusalReason', () => {
	it('returns human-readable refusals for missing, disabled, unauthenticated, and disconnected servers', () => {
		expect(mcpToolRefusalReason(undefined)).toBe('MCP server is not configured.')
		expect(mcpToolRefusalReason(mcpStatus({ disabled: true }))).toBe(
			'MCP server "github" is disabled.',
		)
		expect(mcpToolRefusalReason(mcpStatus({ authState: 'expired' }))).toBe(
			'MCP server "github" requires authentication (expired).',
		)
		expect(mcpToolRefusalReason(mcpStatus({ state: 'failed' }))).toBe(
			'MCP server "github" is not connected (failed).',
		)
		expect(mcpToolRefusalReason(mcpStatus())).toBeNull()
	})
})

describe('readMcpConnections', () => {
	beforeEach(() => {
		vi.clearAllMocks()
	})

	it('rejects invalid input and isolates cross-org, blocked, and unversioned agents', async () => {
		const { env, idFromName } = makeEnv()

		const bad = await readMcpConnections({ orgId: '', agentId: 'agent_1', userId: 'user_1' }, env)
		expect(bad.ok).toBe(false)
		if (!bad.ok) expect(bad.status).toBe('BAD_REQUEST')
		expect(loadAgentTurnMock).not.toHaveBeenCalled()

		loadAgentTurnMock.mockResolvedValueOnce({ ...VALID_AGENT, organizationId: 'org_other' })
		expect(await readMcpConnections(VALID_OWNER, env)).toEqual({
			ok: false,
			status: 'NOT_FOUND',
			message: 'Agent not found.',
		})

		loadAgentTurnMock.mockResolvedValueOnce({
			...VALID_AGENT,
			blocked: { code: 'org_suspended', message: 'Suspended.' },
		})
		expect(await readMcpConnections(VALID_OWNER, env)).toEqual({
			ok: false,
			status: 'FORBIDDEN',
			message: 'Suspended.',
		})

		loadAgentTurnMock.mockResolvedValueOnce({
			...VALID_AGENT,
			versionId: null,
			versionNumber: null,
		})
		expect(await readMcpConnections(VALID_OWNER, env)).toEqual({
			ok: false,
			status: 'BAD_REQUEST',
			message: 'This agent has no saved version.',
		})
		expect(idFromName).not.toHaveBeenCalled()
	})

	it('routes to the member DO and strips authUrl/extra fields from returned MCP connections', async () => {
		const getMcpStatus = vi.fn().mockResolvedValue([
			{
				name: 'notion',
				url: 'https://mcp.notion.com/sse',
				state: 'authenticating',
				error: null,
				authUrl: 'https://oauth.secret/authorize?token=leak',
				secret: 'do-not-leak',
			},
		])
		const { env, idFromName } = makeEnv(getMcpStatus)
		loadAgentTurnMock.mockResolvedValueOnce(VALID_AGENT)

		const res = await readMcpConnections(VALID_OWNER, env)
		expect(idFromName).toHaveBeenCalledWith(connectInstanceName('agent_1', 'user_1'))
		expect(res).toEqual({
			ok: true,
			result: {
				servers: [
					{
						name: 'notion',
						url: 'https://mcp.notion.com/sse',
						state: 'authenticating',
						error: null,
					},
				],
			},
		})
	})
})
