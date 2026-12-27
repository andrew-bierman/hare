import { afterEach, describe, expect, it } from 'vitest'
import {
	clearMcpCatalogCache,
	createApi,
	CURATED_MCP_CATALOG,
	extractHeaderHints,
	invoke,
	listMcpCatalogOp,
	normalizeRegistryServer,
	type Principal,
	suggestMcpServerName,
} from '../src'

const TEST_PRINCIPAL: Principal = {
	user: { id: 'user-1', name: 'Ada', email: 'ada@example.test', image: null },
	isPlatformAdmin: async () => false,
}

afterEach(() => {
	clearMcpCatalogCache()
})

describe('suggestMcpServerName', () => {
	it('normalizes namespaced registry ids into valid Hare server names', () => {
		expect(suggestMcpServerName('ac.colleague/meeting-polls')).toBe('meeting-polls')
		expect(suggestMcpServerName('io.github.foo/My_Cool.Server')).toBe('my-cool-server')
		expect(suggestMcpServerName('org/123-service')).toBe('mcp-123-service')
		expect(suggestMcpServerName('org/' + 'a'.repeat(50))).toHaveLength(32)
	})
})

describe('extractHeaderHints', () => {
	it('extracts header metadata without secrets and skips invalid header names', () => {
		const hints = extractHeaderHints([
			{
				name: 'Authorization',
				description: 'Bearer token',
				isSecret: true,
				isRequired: true,
				value: 'super-secret-value-must-never-appear',
			},
			{ name: 'authorization', isSecret: false }, // case-insensitive duplicate
			{ name: 'Invalid Header\nName', isSecret: true },
			{ name: 'X-Api-Key', isSecret: true, isRequired: false },
		])
		expect(hints).toEqual([
			{ name: 'Authorization', description: 'Bearer token', isSecret: true, isRequired: true },
			{ name: 'X-Api-Key', description: null, isSecret: true, isRequired: false },
		])
	})
})

describe('normalizeRegistryServer', () => {
	it('filters out stdio-only, deleted, non-https, private, composio, and hare-hosted entries', () => {
		const stdioOnly = normalizeRegistryServer({
			server: { name: 'org/stdio', packages: [{ registryType: 'npm', identifier: 'foo' }] },
		})
		expect(stdioOnly).toBeNull()

		const deleted = normalizeRegistryServer({
			server: {
				name: 'org/deleted',
				remotes: [{ type: 'streamable-http', url: 'https://mcp.example.com/mcp' }],
			},
			_meta: { 'io.modelcontextprotocol.registry/official': { status: 'deleted' } },
		})
		expect(deleted).toBeNull()

		const badUrls = [
			'http://mcp.example.com/mcp',
			'https://10.0.0.1/mcp',
			'https://localhost/mcp',
			'https://user:pass@mcp.example.com/mcp',
			'https://mcp.composio.dev/mcp',
			'https://hare.example.com/mcp',
		]
		for (const url of badUrls) {
			const res = normalizeRegistryServer(
				{
					server: {
						name: 'org/bad',
						remotes: [{ type: 'streamable-http', url }],
					},
				},
				['hare.example.com'],
			)
			expect(res).toBeNull()
		}
	})

	it('prefers streamable-http over sse and preserves header hints', () => {
		const res = normalizeRegistryServer({
			server: {
				name: 'acme/docs',
				title: 'Acme Docs',
				description: 'Search Acme docs',
				websiteUrl: 'https://acme.example.com',
				repository: { url: 'https://github.com/acme/docs' },
				remotes: [
					{ type: 'sse', url: 'https://mcp.acme.example.com/sse' },
					{
						type: 'streamable-http',
						url: 'https://mcp.acme.example.com/mcp',
						headers: [{ name: 'X-Docs-Token', isSecret: true, isRequired: true }],
					},
				],
			},
			_meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
		})
		expect(res).toEqual({
			isLatest: true,
			entry: {
				id: 'acme/docs',
				name: 'docs',
				title: 'Acme Docs',
				description: 'Search Acme docs',
				url: 'https://mcp.acme.example.com/mcp',
				transport: 'streamable-http',
				headers: [{ name: 'X-Docs-Token', description: null, isSecret: true, isRequired: true }],
				websiteUrl: 'https://acme.example.com',
				repositoryUrl: 'https://github.com/acme/docs',
				source: 'registry',
			},
		})
	})
})

describe('listMcpCatalogOp', () => {
	it('requires an authenticated user on the HTTP route', async () => {
		const api = createApi({ db: {} as never, principal: async () => null })
		const res = await api.handle(new Request('https://hare.test/api/v1/mcp/catalog'))
		expect(res.status).toBe(401)
	})

	it('merges curated entries and deduplicated latest registry entries with search query', async () => {
		const requestedUrls: string[] = []
		const fakeFetch = (async (input: string | URL | Request) => {
			requestedUrls.push(typeof input === 'string' ? input : input.toString())
			return Response.json({
				servers: [
					{
						server: {
							name: 'ai.example/memory-v1',
							title: 'Example Memory',
							description: 'Old version',
							remotes: [{ type: 'streamable-http', url: 'https://mem.example.com/v1' }],
						},
						_meta: { 'io.modelcontextprotocol.registry/official': { isLatest: false } },
					},
					{
						server: {
							name: 'ai.example/memory-v1',
							title: 'Example Memory',
							description: 'Latest version',
							remotes: [{ type: 'streamable-http', url: 'https://mem.example.com/mcp' }],
						},
						_meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
					},
					{
						server: {
							name: 'local/stdio-only',
							packages: [{ registryType: 'npm', identifier: 'local-mcp' }],
						},
					},
				],
			})
		}) as unknown as typeof fetch

		const result = await invoke(
			listMcpCatalogOp,
			{ db: {} as never, fetch: fakeFetch as never },
			TEST_PRINCIPAL,
			{ q: 'memory', limit: 10 },
		)

		expect(requestedUrls[0]).toContain('search=memory')
		expect(result.degraded).toBe(false)
		expect(result.entries.some((e) => e.id === 'openmemory' && e.source === 'curated')).toBe(true)
		expect(result.entries.some((e) => e.id === 'cirque')).toBe(false)
		const mem = result.entries.find((e) => e.id === 'ai.example/memory-v1')
		expect(mem?.description).toBe('Latest version')
		expect(mem?.url).toBe('https://mem.example.com/mcp')
	})

	it('falls back gracefully to curated entries when upstream registry fails', async () => {
		const failingFetch = (async () => {
			throw new Error('upstream unreachable')
		}) as unknown as typeof fetch

		const result = await invoke(
			listMcpCatalogOp,
			{ db: {} as never, fetch: failingFetch as never },
			TEST_PRINCIPAL,
			{ q: 'cirque', limit: 20 },
		)

		expect(result.degraded).toBe(true)
		expect(result.entries).toHaveLength(1)
		expect(result.entries[0]?.id).toBe('cirque')
		expect(result.entries[0]?.url).toBe(CURATED_MCP_CATALOG.find((e) => e.id === 'cirque')?.url)
	})
})
