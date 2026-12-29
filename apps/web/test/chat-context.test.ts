import type { McpServerStatus, SubAgentMcpStatus } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { summarizeMcpConnections } from '../src/lib/chat-context'

function server(
	name: string,
	state: McpServerStatus['state'],
	toolCount?: number,
): McpServerStatus {
	return { name, url: `https://${name}.example.com`, state, authUrl: null, error: null, toolCount }
}

describe('summarizeMcpConnections', () => {
	it('returns zeroes when no MCP servers are configured', () => {
		expect(summarizeMcpConnections({ own: [], subAgents: [] })).toEqual({
			totalServers: 0,
			connectedServers: 0,
			needingAction: 0,
			totalTools: 0,
		})
	})

	it('aggregates own and sub-agent MCP servers, tool counts, and attention items', () => {
		const own: McpServerStatus[] = [
			server('github', 'ready', 12),
			server('linear', 'authenticating'),
		]
		const subAgents: SubAgentMcpStatus[] = [
			{
				agentId: 'sub_1',
				agentName: 'Researcher',
				servers: [server('notion', 'connected', 5), server('slack', 'failed')],
			},
		]

		expect(summarizeMcpConnections({ own, subAgents })).toEqual({
			totalServers: 4,
			connectedServers: 2,
			needingAction: 2,
			totalTools: 17,
		})
	})
})
