import type { McpServerStatus, SubAgentMcpStatus } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import {
	mcpNoticeRows,
	mcpNoticeSignature,
	subAgentMcpRefetchInterval,
} from '../src/components/mcp-connections'

const server = (name: string, state: McpServerStatus['state']): McpServerStatus => ({
	name,
	url: `https://${name}.test/mcp`,
	state,
	authUrl: null,
	error: null,
})

const helper = (...servers: McpServerStatus[]): SubAgentMcpStatus => ({
	agentId: 'agent-helper',
	agentName: 'Helper',
	servers,
})

describe('mcpNoticeRows', () => {
	it("should list this agent's servers needing action, then each sub-agent's", () => {
		const rows = mcpNoticeRows({
			own: [server('mine', 'failed'), server('fine', 'ready')],
			subAgents: [helper(server('theirs', 'authenticating'), server('ok', 'ready'))],
		})
		expect(rows.map((r) => [r.subAgent?.name, r.status.name])).toEqual([
			[undefined, 'mine'],
			['Helper', 'theirs'],
		])
	})

	it('should tell apart the same server on the agent and on a sub-agent', () => {
		const same = server('crm', 'authenticating')
		const own = mcpNoticeRows({ own: [same], subAgents: [] })
		const sub = mcpNoticeRows({ own: [], subAgents: [helper(same)] })
		expect(mcpNoticeSignature(own)).not.toBe(mcpNoticeSignature(sub))
	})
})

describe('subAgentMcpRefetchInterval', () => {
	it('should poll only while a sub-agent server is unfinished', () => {
		expect(subAgentMcpRefetchInterval(undefined)).toBe(false)
		expect(subAgentMcpRefetchInterval([helper(server('a', 'ready'))])).toBe(false)
		expect(subAgentMcpRefetchInterval([helper(server('a', 'rejected'))])).toBe(false)
		expect(subAgentMcpRefetchInterval([helper(server('a', 'authenticating'))])).toBe(5_000)
		expect(subAgentMcpRefetchInterval([helper(server('a', 'connecting'))])).toBe(5_000)
	})
})
