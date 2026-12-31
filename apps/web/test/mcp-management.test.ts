import type { AgentDefinition, McpServerStatus } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { McpFleetSummaryBar } from '../src/components/agent-settings/mcp-section'
import type { McpCatalogEntry } from '../src/lib/mcp-catalog'
import {
	countMcpCatalogFacets,
	DEFAULT_MCP_CATALOG_FILTER,
	filterConnectedApps,
	filterMcpCatalogEntries,
	safeExternalHttpUrl,
	suggestMcpServerNameFromUrl,
	summarizeConnectedApps,
	summarizeMcpFleet,
} from '../src/lib/mcp-management'
import { ConnectedAppsConsole } from '../src/routes/_app/connected-apps'

type McpServer = AgentDefinition['mcp']['servers'][number]

const serverConfig = (
	name: string,
	url = `https://mcp.${name}.example.com/mcp`,
	transport: McpServer['transport'] = 'auto',
): McpServer => ({
	name,
	url,
	transport,
	approval: 'auto',
	elicitation: 'off',
})

const serverStatus = (
	name: string,
	state: McpServerStatus['state'],
	toolCount?: number,
): McpServerStatus => ({
	name,
	url: `https://mcp.${name}.example.com/mcp`,
	state,
	authUrl: null,
	error: null,
	...(toolCount !== undefined ? { toolCount } : {}),
})

const catalogEntries: McpCatalogEntry[] = [
	{
		id: 'openmemory',
		name: 'openmemory',
		title: 'OpenMemory',
		description: 'Persistent memory',
		url: 'https://openmemory.example.com/mcp',
		transport: 'streamable-http',
		headers: [],
		websiteUrl: 'https://openmemory.example.com',
		repositoryUrl: 'https://github.com/example/openmemory',
		source: 'curated',
		requiresAuth: false,
	},
	{
		id: 'linear/mcp',
		name: 'linear',
		title: 'Linear',
		description: 'Issue tracking',
		url: 'https://mcp.linear.app/mcp',
		transport: 'sse',
		headers: [],
		websiteUrl: 'https://linear.app',
		repositoryUrl: null,
		source: 'registry',
		requiresAuth: true,
	},
]

describe('summarizeMcpFleet', () => {
	it('counts a server the member disconnected as neither failed nor connecting', () => {
		const server: McpServerConfig = {
			name: 'docs',
			url: 'https://docs.example/mcp',
			transport: 'auto',
			approval: 'never',
			elicitation: 'off',
		}
		const summary = summarizeMcpFleet({
			servers: [server],
			saved: [server],
			statuses: [
				{ name: 'docs', url: server.url, state: 'disconnected', authUrl: null, error: null },
			],
		})
		expect(summary).toMatchObject({ saved: 1, connected: 0, connecting: 0, failed: 0 })
	})

	it('aggregates saved, unsaved, connected, auth, failed, connecting, and tool counts', () => {
		const saved = [
			serverConfig('github'),
			serverConfig('linear'),
			serverConfig('broken'),
			serverConfig('booting'),
		]
		const servers = [...saved, serverConfig('draft')]
		const statuses = [
			serverStatus('github', 'ready', 12),
			serverStatus('linear', 'authenticating'),
			serverStatus('broken', 'failed'),
			serverStatus('booting', 'connecting'),
		]
		const summary = summarizeMcpFleet({ servers, saved, statuses })
		expect(summary).toEqual({
			total: 5,
			saved: 4,
			unsaved: 1,
			connected: 1,
			needsAuth: 1,
			connecting: 1,
			failed: 1,
			totalTools: 12,
		})
	})

	it('marks servers with changed URLs or transports as unsaved', () => {
		const saved = [serverConfig('docs', 'https://a.example.com/mcp', 'auto')]
		const edited = [serverConfig('docs', 'https://a.example.com/mcp', 'sse')]
		const summary = summarizeMcpFleet({
			servers: edited,
			saved,
			statuses: [serverStatus('docs', 'ready', 5)],
		})
		expect(summary.saved).toBe(0)
		expect(summary.unsaved).toBe(1)
		expect(summary.totalTools).toBe(0)
	})
})

describe('suggestMcpServerNameFromUrl', () => {
	it('derives clean slugs from HTTPS URLs while skipping generic subdomains and collisions', () => {
		expect(suggestMcpServerNameFromUrl('https://mcp.linear.app/mcp')).toBe('linear')
		expect(suggestMcpServerNameFromUrl('https://api.github.com/mcp')).toBe('github')
		expect(suggestMcpServerNameFromUrl('https://openmemory.biermancollective.com/mcp')).toBe(
			'openmemory',
		)
		expect(suggestMcpServerNameFromUrl('https://mcp.linear.app/mcp', ['linear'])).toBe('linear-2')
		expect(suggestMcpServerNameFromUrl('https://123.example.com/mcp')).toBe('s-123')
		expect(suggestMcpServerNameFromUrl('http://insecure.example.com/mcp')).toBeNull()
		expect(suggestMcpServerNameFromUrl('not-a-url')).toBeNull()
	})
})

describe('MCP catalog facets and safe links', () => {
	it('counts facets and filters entries by source, auth requirement, and transport', () => {
		expect(countMcpCatalogFacets(catalogEntries)).toEqual({
			total: 2,
			curated: 1,
			registry: 1,
			noAuth: 1,
			requiresAuth: 1,
		})
		expect(
			filterMcpCatalogEntries(catalogEntries, {
				...DEFAULT_MCP_CATALOG_FILTER,
				source: 'curated',
			}).map((e) => e.id),
		).toEqual(['openmemory'])
		expect(
			filterMcpCatalogEntries(catalogEntries, {
				...DEFAULT_MCP_CATALOG_FILTER,
				auth: 'requires-auth',
			}).map((e) => e.id),
		).toEqual(['linear/mcp'])
		expect(
			filterMcpCatalogEntries(catalogEntries, {
				...DEFAULT_MCP_CATALOG_FILTER,
				transport: 'sse',
			}).map((e) => e.id),
		).toEqual(['linear/mcp'])
	})

	it('only allows http and https external URLs', () => {
		expect(safeExternalHttpUrl('https://example.com/docs')).toBe('https://example.com/docs')
		expect(safeExternalHttpUrl('javascript:alert(1)')).toBeNull()
		expect(safeExternalHttpUrl('data:text/html,hi')).toBeNull()
		expect(safeExternalHttpUrl(null)).toBeNull()
	})
})

describe('Connected Apps filtering and SSR markup', () => {
	const apps = [
		{
			consentId: 'c1',
			clientId: 'client_trail',
			clientName: 'Trail Notes',
			clientDisabled: false,
			organizationName: 'Alpine',
			scopes: ['hare:read', 'hare:write'],
			updatedAt: '2026-12-29T00:00:00.000Z',
		},
		{
			consentId: 'c2',
			clientId: 'client_audit',
			clientName: 'Audit Bot',
			clientDisabled: true,
			organizationName: null,
			scopes: ['hare:read'],
			updatedAt: '2026-12-28T00:00:00.000Z',
		},
	]

	it('summarizes and filters connected apps by query, scope, and status', () => {
		expect(summarizeConnectedApps(apps)).toEqual({
			total: 2,
			active: 1,
			disabled: 1,
			uniqueScopes: ['hare:read', 'hare:write'],
		})
		expect(filterConnectedApps(apps, { query: 'alpine' }).map((a) => a.consentId)).toEqual(['c1'])
		expect(filterConnectedApps(apps, { scope: 'hare:write' }).map((a) => a.consentId)).toEqual([
			'c1',
		])
		expect(filterConnectedApps(apps, { status: 'disabled' }).map((a) => a.consentId)).toEqual([
			'c2',
		])
	})

	it('renders McpFleetSummaryBar and ConnectedAppsConsole cleanly', () => {
		const fleetHtml = renderToStaticMarkup(
			createElement(McpFleetSummaryBar, {
				summary: {
					total: 3,
					saved: 2,
					unsaved: 1,
					connected: 1,
					needsAuth: 1,
					connecting: 0,
					failed: 0,
					totalTools: 8,
				},
				onRefresh: () => undefined,
			}),
		)
		expect(fleetHtml).toContain('3 / 10 servers')
		expect(fleetHtml).toContain('1/2 connected')
		expect(fleetHtml).toContain('8 tools')
		expect(fleetHtml).toContain('1 needs sign-in')
		expect(fleetHtml).toContain('1 unsaved')
		expect(fleetHtml).toContain('Refresh MCP server status')

		const consoleHtml = renderToStaticMarkup(
			createElement(ConnectedAppsConsole, {
				apps,
				searchQuery: '',
				selectedScope: null,
				selectedStatus: 'all',
				copiedClientId: null,
				revoking: false,
				onSearchQueryChange: () => undefined,
				onSelectedScopeChange: () => undefined,
				onSelectedStatusChange: () => undefined,
				onCopyClientId: () => undefined,
				onRevoke: () => undefined,
			}),
		)
		expect(consoleHtml).toContain('2 connected apps')
		expect(consoleHtml).toContain('1 active')
		expect(consoleHtml).toContain('1 disabled')
		expect(consoleHtml).toContain('All (2)')
		expect(consoleHtml).toContain('Active (1)')
		expect(consoleHtml).toContain('Disabled (1)')
		expect(consoleHtml).toContain('All permissions')
		expect(consoleHtml).toContain('Trail Notes')
		expect(consoleHtml).toContain('client_trail')
	})
})
