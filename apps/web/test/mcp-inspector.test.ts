import type { McpServerStatus, SubAgentMcpStatus } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ChatContextMcpPanel } from '../src/components/chat-context-sheet'
import { McpToolsInspectorView } from '../src/components/mcp-tools-dialog'
import { filterMcpContextServers, filterMcpTools, inspectMcpServer } from '../src/lib/mcp-inspector'

const githubServer: McpServerStatus = {
	name: 'github',
	url: 'https://api.githubcopilot.com/mcp/',
	state: 'ready',
	authUrl: null,
	error: null,
	transport: 'streamable-http',
	authState: 'authenticated',
	lastConnectedAt: '2026-12-29T18:00:00.000Z',
	toolCount: 4,
	tools: ['list_issues', 'create_pr', 'search_code', 'get_file'],
	recentToolsUsed: ['search_code'],
}

const linearServer: McpServerStatus = {
	name: 'linear',
	url: 'https://mcp.linear.app/mcp',
	state: 'authenticating',
	authUrl: 'https://linear.app/oauth',
	error: null,
	transport: 'sse',
	authState: 'authenticating',
}

const subAgentEntry: SubAgentMcpStatus = {
	agentId: 'sub_research',
	agentName: 'Researcher',
	servers: [
		{
			name: 'docs',
			url: 'https://docs.example.com/mcp',
			state: 'ready',
			authUrl: null,
			error: null,
			toolCount: 2,
			tools: ['search_docs', 'read_page'],
		},
	],
}

describe('inspectMcpServer and filterMcpTools', () => {
	it('extracts transport, auth, tool counts, and attention flags from McpServerStatus', () => {
		const diag = inspectMcpServer(githubServer)
		expect(diag.transportLabel).toBe('Streamable HTTP')
		expect(diag.authLabel).toBe('Signed in')
		expect(diag.toolCount).toBe(4)
		expect(diag.isConnected).toBe(true)
		expect(diag.needsAttention).toBe(false)
		expect(diag.recentTools.has('search_code')).toBe(true)

		const authDiag = inspectMcpServer(linearServer)
		expect(authDiag.transportLabel).toBe('SSE')
		expect(authDiag.authLabel).toBe('Sign-in pending')
		expect(authDiag.needsAttention).toBe(true)
		expect(authDiag.isConnected).toBe(false)
	})

	it('filters discovered tools and sorts recently used tools first', () => {
		const recent = new Set(['search_code'])
		expect(
			filterMcpTools(['list_issues', 'create_pr', 'search_code', 'get_file'], '', recent),
		).toEqual([
			{ name: 'search_code', recent: true },
			{ name: 'create_pr', recent: false },
			{ name: 'get_file', recent: false },
			{ name: 'list_issues', recent: false },
		])
		expect(
			filterMcpTools(['list_issues', 'create_pr', 'search_code'], 'ISSUE', recent).map(
				(t) => t.name,
			),
		).toEqual(['list_issues'])
	})
})

describe('filterMcpContextServers', () => {
	it('matches own and sub-agent servers by server name, tool name, sub-agent name, and health state', () => {
		const byTool = filterMcpContextServers({
			own: [githubServer, linearServer],
			subAgents: [subAgentEntry],
			query: 'search_docs',
			filter: 'all',
		})
		expect(byTool.own).toEqual([])
		expect(byTool.subAgents.map((s) => s.agentName)).toEqual(['Researcher'])
		expect(byTool.matchedCount).toBe(1)

		const attentionOnly = filterMcpContextServers({
			own: [githubServer, linearServer],
			subAgents: [subAgentEntry],
			query: '',
			filter: 'attention',
		})
		expect(attentionOnly.own.map((s) => s.name)).toEqual(['linear'])
		expect(attentionOnly.subAgents).toEqual([])
		expect(attentionOnly.matchedCount).toBe(1)

		const connectedOnly = filterMcpContextServers({
			own: [githubServer, linearServer],
			subAgents: [subAgentEntry],
			query: '',
			filter: 'connected',
		})
		expect(connectedOnly.own.map((s) => s.name)).toEqual(['github'])
		expect(connectedOnly.subAgents.map((s) => s.agentName)).toEqual(['Researcher'])
		expect(connectedOnly.matchedCount).toBe(2)
	})
})

describe('McpToolsInspectorView and ChatContextMcpPanel SSR markup', () => {
	it('renders diagnostics badges, recent tools indicator, and searchable tool list', () => {
		const html = renderToStaticMarkup(
			createElement(McpToolsInspectorView, {
				status: githubServer,
				searchQuery: '',
				copiedTool: 'search_code',
				onSearchQueryChange: () => undefined,
				onCopyTool: () => undefined,
			}),
		)
		expect(html).toContain('data-mcp-tools-inspector="github"')
		expect(html).toContain('Streamable HTTP')
		expect(html).toContain('Signed in')
		expect(html).toContain('1 recently used')
		expect(html).toContain('search_code')
		expect(html).toContain('Recent')
		expect(html).toContain('Filter tools by name')
	})

	it('renders ChatContextMcpPanel fleet header, filters, own servers, and sub-agent servers', () => {
		const html = renderToStaticMarkup(
			createElement(ChatContextMcpPanel, {
				agentId: 'agent_1',
				agentName: 'Planner',
				own: [githubServer, linearServer],
				subAgents: [subAgentEntry],
				searchQuery: '',
				filter: 'all',
				onSearchQueryChange: () => undefined,
				onFilterChange: () => undefined,
				renderActions: (status) => createElement('span', null, status.state),
				settingsLink: createElement('span', null, 'Configure'),
			}),
		)
		expect(html).toContain('data-chat-context-mcp')
		expect(html).toContain('2/3 connected')
		expect(html).toContain('6 live tools')
		expect(html).toContain('1 needs action')
		expect(html).toContain('All (3)')
		expect(html).toContain('Connected (2)')
		expect(html).toContain('Needs action (1)')
		expect(html).toContain('Sub-agent · Researcher')
		expect(html).toContain('github')
		expect(html).toContain('linear')
	})
})
