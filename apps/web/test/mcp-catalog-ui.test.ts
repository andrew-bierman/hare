import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { McpCatalogBrowserView } from '../src/components/agent-settings/mcp-section'
import { uniqueMcpServerName } from '../src/lib/mcp-catalog'

describe('uniqueMcpServerName', () => {
	it('returns the suggested name when available and appends a numeric suffix on collision', () => {
		expect(uniqueMcpServerName('openmemory', [])).toBe('openmemory')
		expect(uniqueMcpServerName('openmemory', ['openmemory'])).toBe('openmemory-2')
		expect(uniqueMcpServerName('openmemory', ['openmemory', 'openmemory-2'])).toBe('openmemory-3')
	})

	it('keeps suffixed names within 32 characters', () => {
		const long = 'a'.repeat(32)
		const next = uniqueMcpServerName(long, [long])
		expect(next.length).toBeLessThanOrEqual(32)
		expect(next.endsWith('-2')).toBe(true)
	})
})

describe('McpCatalogBrowserView', () => {
	it('renders curated and registry entries, header hints, and added state', () => {
		const html = renderToStaticMarkup(
			createElement(McpCatalogBrowserView, {
				open: true,
				query: '',
				entries: [
					{
						id: 'openmemory',
						name: 'openmemory',
						title: 'OpenMemory',
						description: 'Persistent memory',
						url: 'https://openmemory.biermancollective.com/mcp',
						transport: 'streamable-http',
						headers: [],
						websiteUrl: null,
						repositoryUrl: null,
						source: 'curated',
					},
					{
						id: 'acme/docs',
						name: 'docs',
						title: 'Acme Docs',
						description: 'Docs search',
						url: 'https://mcp.acme.example.com/mcp',
						transport: 'sse',
						headers: [
							{ name: 'Authorization', description: null, isSecret: true, isRequired: true },
						],
						websiteUrl: null,
						repositoryUrl: null,
						source: 'registry',
					},
				],
				configuredUrls: new Set(['https://openmemory.biermancollective.com/mcp']),
				degraded: true,
				onToggleOpen: () => {},
				onQueryChange: () => {},
				onAdd: () => {},
			}),
		)

		expect(html).toContain('OpenMemory')
		expect(html).toContain('Curated')
		expect(html).toContain('Added')
		expect(html).toContain('Acme Docs')
		expect(html).toContain('Registry')
		expect(html).toContain('Headers: Authorization')
		expect(html).toContain('Official MCP Registry is currently unreachable')
		expect(html).toContain('All (2)')
		expect(html).toContain('Showing 2 of 2')
	})

	it('renders docs and repository links for catalog entries with safe http(s) URLs', () => {
		const html = renderToStaticMarkup(
			createElement(McpCatalogBrowserView, {
				open: true,
				query: '',
				entries: [
					{
						id: 'openmemory',
						name: 'openmemory',
						title: 'OpenMemory',
						description: 'Persistent memory',
						url: 'https://openmemory.biermancollective.com/mcp',
						transport: 'streamable-http',
						headers: [],
						websiteUrl: 'https://openmemory.example.com',
						repositoryUrl: 'https://github.com/example/openmemory',
						source: 'curated',
					},
				],
				configuredUrls: new Set<string>(),
				onToggleOpen: () => {},
				onQueryChange: () => {},
				onAdd: () => {},
			}),
		)
		expect(html).toContain('href="https://openmemory.example.com/"')
		expect(html).toContain('Docs')
		expect(html).toContain('href="https://github.com/example/openmemory"')
		expect(html).toContain('Repository')
	})
})
