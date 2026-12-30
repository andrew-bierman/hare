import { mcpUrlProblem } from '@hare/definition'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
	clearMcpCatalogCache,
	createApi,
	CURATED_MCP_CATALOG,
	extractHeaderHints,
	invoke,
	listMcpCatalogOp,
	McpCatalogEntrySchema,
	normalizeRegistryServer,
	type Principal,
	suggestMcpServerName,
} from '../src'

const TEST_PRINCIPAL: Principal = {
	user: { id: 'user-1', name: 'Ada', email: 'ada@example.test', image: null },
	isPlatformAdmin: async () => false,
}

afterEach(() => {
	vi.restoreAllMocks()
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
			'https://server.smithery.ai/@vendor/server/mcp',
			'https://vendor.run.tools/mcp',
			'https://api.universalmcp.app/mcp',
			'https://mcp.agentapigate.ai/mcp',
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

describe('CURATED_MCP_CATALOG', () => {
	it('contains valid, unique, first-party HTTPS Streamable HTTP entries', () => {
		const ids = new Set<string>()
		const names = new Set<string>()
		const urls = new Set<string>()

		expect(CURATED_MCP_CATALOG.length).toBeGreaterThanOrEqual(20)
		for (const entry of CURATED_MCP_CATALOG) {
			expect(McpCatalogEntrySchema.parse(entry)).toEqual(entry)
			expect(entry.source).toBe('curated')
			expect(entry.transport).toBe('streamable-http')
			expect(entry.name).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
			expect(entry.url.startsWith('https://')).toBe(true)
			expect(mcpUrlProblem(entry.url, { hareHosts: [] })).toBeNull()
			expect(ids.has(entry.id)).toBe(false)
			expect(names.has(entry.name)).toBe(false)
			const normalizedUrl = entry.url.replace(/\/+$/, '').toLowerCase()
			expect(urls.has(normalizedUrl)).toBe(false)
			ids.add(entry.id)
			names.add(entry.name)
			urls.add(normalizedUrl)
		}

		for (const expectedId of [
			'openmemory',
			'cirque',
			'context7',
			'deepwiki',
			'cloudflare-docs',
			'github',
			'linear',
			'notion',
			'sentry',
			'cloudflare',
			'supabase',
			'neon',
			'vercel',
			'stripe',
			'figma',
			'exa',
			'semgrep',
			'slack',
			'atlassian',
			'posthog',
		]) {
			expect(ids.has(expectedId)).toBe(true)
		}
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

	it('deduplicates registry entries whose URL matches a curated server modulo trailing slash', async () => {
		const fakeFetch = (() =>
			Promise.resolve(
				Response.json({
					servers: [
						{
							server: {
								name: 'com.github/github-mcp-server',
								title: 'GitHub MCP',
								description: 'Duplicate from registry',
								remotes: [{ type: 'streamable-http', url: 'https://api.githubcopilot.com/mcp' }],
							},
							_meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
						},
					],
				}),
			)) as unknown as typeof fetch

		const result = await invoke(
			listMcpCatalogOp,
			{ db: {} as never, fetch: fakeFetch },
			TEST_PRINCIPAL,
			{ q: 'github', limit: 10 },
		)

		const githubEntries = result.entries.filter(
			(e) => new URL(e.url).hostname === 'api.githubcopilot.com',
		)
		expect(githubEntries).toHaveLength(1)
		expect(githubEntries[0]?.source).toBe('curated')
	})

	it('curated catalog has 50+ valid first-party entries with live OpenMemory URL and popular connectors first', () => {
		expect(CURATED_MCP_CATALOG.length).toBeGreaterThanOrEqual(50)

		const ids = new Set<string>()
		const urls = new Set<string>()
		for (const entry of CURATED_MCP_CATALOG) {
			expect(ids.has(entry.id), `duplicate curated id ${entry.id}`).toBe(false)
			ids.add(entry.id)
			const normalizedUrl = entry.url.replace(/\/+$/, '').toLowerCase()
			expect(urls.has(normalizedUrl), `duplicate curated url ${entry.url}`).toBe(false)
			urls.add(normalizedUrl)
			expect(entry.name).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
			expect(entry.source).toBe('curated')
		}

		const openmemory = CURATED_MCP_CATALOG.find((e) => e.id === 'openmemory')
		expect(openmemory?.url).toBe('https://openmemory.biermancollective.com/mcp')
		expect(openmemory?.requiresAuth).toBe(true)

		for (const popular of [
			'github',
			'notion',
			'linear',
			'stripe',
			'sentry',
			'slack',
			'cloudflare',
			'supabase',
			'neon',
			'posthog',
		]) {
			expect(ids.has(popular), `missing popular connector ${popular}`).toBe(true)
		}
	})

	it('coalesces concurrent default-fetch registry lookups and recovers cleanly after errors', async () => {
		let releaseFetch!: () => void
		const gate = new Promise<void>((resolve) => {
			releaseFetch = resolve
		})
		let calls = 0
		vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
			calls += 1
			if (calls === 1) {
				await gate
				return Response.json({
					servers: [
						{
							server: {
								name: 'ai.example/shared-tool',
								title: 'Shared Tool',
								description: 'Coalesced entry',
								remotes: [{ type: 'streamable-http', url: 'https://shared.example.com/mcp' }],
							},
							_meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
						},
					],
				})
			}
			throw new Error('upstream down')
		})

		const p1 = invoke(listMcpCatalogOp, { db: {} as never }, TEST_PRINCIPAL, {
			q: 'shared-tool',
			limit: 10,
		})
		const p2 = invoke(listMcpCatalogOp, { db: {} as never }, TEST_PRINCIPAL, {
			q: 'shared-tool',
			limit: 10,
		})
		releaseFetch()
		const [r1, r2] = await Promise.all([p1, p2])
		expect(calls).toBe(1)
		expect(r1.degraded).toBe(false)
		expect(r2.degraded).toBe(false)
		expect(r1.entries.some((e) => e.id === 'ai.example/shared-tool')).toBe(true)
		expect(r2.entries.some((e) => e.id === 'ai.example/shared-tool')).toBe(true)

		// Cache hit avoids a second upstream fetch, even when limit varies within the same upstreamLimit bucket (e.g. 10 vs 15 -> upstreamLimit=50).
		const r3 = await invoke(listMcpCatalogOp, { db: {} as never }, TEST_PRINCIPAL, {
			q: 'shared-tool',
			limit: 15,
		})
		expect(calls).toBe(1)
		expect(r3.entries.some((e) => e.id === 'ai.example/shared-tool')).toBe(true)

		// Failed coalesced fetches degrade both callers without leaving a stuck in-flight entry.
		const [fail1, fail2] = await Promise.all([
			invoke(listMcpCatalogOp, { db: {} as never }, TEST_PRINCIPAL, { q: 'cirque', limit: 10 }),
			invoke(listMcpCatalogOp, { db: {} as never }, TEST_PRINCIPAL, { q: 'cirque', limit: 10 }),
		])
		expect(calls).toBe(2)
		expect(fail1.degraded).toBe(true)
		expect(fail2.degraded).toBe(true)
		expect(fail1.entries[0]?.id).toBe('cirque')
	})
})
