// Free, zero-subscription MCP Catalog backed by the Official MCP Registry plus a curated
// fallback list of first-party and public remote MCP servers that Hare can connect to directly.
import { mcpUrlProblem } from '@hare/definition'
import * as z from 'zod'
import { defineOperation } from './operation'

export const MCP_REGISTRY_BASE_URL = 'https://registry.modelcontextprotocol.io/v0/servers'
const REGISTRY_TIMEOUT_MS = 5_000
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1_000
const CATALOG_CACHE_MAX_ENTRIES = 50
const DEFAULT_LIMIT = 24
const MAX_LIMIT = 100

/** Paid/intermediary proxy domains that require an external subscription rather than direct MCP. */
const EXCLUDED_INTERMEDIARY_HOSTS = ['composio.dev', 'mcp.composio.dev'] as const

const HTTP_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export const McpCatalogHeaderHintSchema = z.object({
	name: z.string(),
	description: z.string().nullable(),
	isSecret: z.boolean(),
	isRequired: z.boolean(),
})
export type McpCatalogHeaderHint = z.infer<typeof McpCatalogHeaderHintSchema>

export const McpCatalogEntrySchema = z.object({
	id: z.string(),
	/** Suggested Hare-compatible server name (`/^[a-z][a-z0-9-]{0,31}$/`). */
	name: z.string(),
	title: z.string(),
	description: z.string(),
	url: z.string(),
	transport: z.enum(['streamable-http', 'sse']),
	headers: z.array(McpCatalogHeaderHintSchema),
	websiteUrl: z.string().nullable(),
	repositoryUrl: z.string().nullable(),
	source: z.enum(['registry', 'curated']),
})
export type McpCatalogEntry = z.infer<typeof McpCatalogEntrySchema>

export const ListMcpCatalogQuery = z.object({
	q: z.string().trim().max(200).optional(),
	limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT),
})
export type ListMcpCatalogQuery = z.infer<typeof ListMcpCatalogQuery>

export const ListMcpCatalogOutput = z.object({
	entries: z.array(McpCatalogEntrySchema),
	degraded: z.boolean(),
})
export type ListMcpCatalogOutput = z.infer<typeof ListMcpCatalogOutput>

/** Curated built-in remote MCP servers (first-party & free public endpoints, zero subscription). */
export const CURATED_MCP_CATALOG: readonly McpCatalogEntry[] = [
	{
		id: 'openmemory',
		name: 'openmemory',
		title: 'OpenMemory',
		description:
			'Persistent, graph-aware personal memory across conversations (remember, recall, profile, forget).',
		url: 'https://openmemory-api.abbierman101.workers.dev/mcp',
		transport: 'streamable-http',
		headers: [],
		websiteUrl: 'https://github.com/andrew-bierman/openmemory',
		repositoryUrl: 'https://github.com/andrew-bierman/openmemory',
		source: 'curated',
	},
	{
		id: 'cirque',
		name: 'cirque',
		title: 'Cirque',
		description:
			'Ski resort snow conditions, lift status, mountain forecasts, and terrain insights.',
		url: 'https://mcp.cirque.ski/mcp',
		transport: 'streamable-http',
		headers: [],
		websiteUrl: 'https://cirque.ski',
		repositoryUrl: 'https://github.com/andrew-bierman/cirque',
		source: 'curated',
	},
	{
		id: 'context7',
		name: 'context7',
		title: 'Context7',
		description: 'Up-to-date library documentation and code examples for any framework or SDK.',
		url: 'https://mcp.context7.com/mcp',
		transport: 'streamable-http',
		headers: [],
		websiteUrl: 'https://context7.com',
		repositoryUrl: 'https://github.com/upstash/context7',
		source: 'curated',
	},
	{
		id: 'deepwiki',
		name: 'deepwiki',
		title: 'DeepWiki',
		description: 'Read architecture wikis and ask questions about public GitHub repositories.',
		url: 'https://mcp.deepwiki.com/mcp',
		transport: 'streamable-http',
		headers: [],
		websiteUrl: 'https://deepwiki.com',
		repositoryUrl: null,
		source: 'curated',
	},
]

function trimTrailingHyphens(value: string): string {
	let end = value.length
	while (end > 0 && value.charCodeAt(end - 1) === 45) end--
	return end === value.length ? value : value.slice(0, end)
}

/** Converts a registry server identifier (e.g. `ac.colleague/meeting-polls`) into a valid Hare MCP name. */
export function suggestMcpServerName(rawId: string): string {
	const tail = rawId.includes('/') ? (rawId.split('/').pop() ?? rawId) : rawId
	let slug = tail
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join('-')
	if (!slug || !/^[a-z]/.test(slug)) {
		slug = trimTrailingHyphens(`mcp-${slug}`)
	}
	return trimTrailingHyphens(slug.slice(0, 32)) || 'mcp-server'
}

/** Extracts non-secret header hints from an Official MCP Registry `remote.headers` array. */
export function extractHeaderHints(rawHeaders: unknown): McpCatalogHeaderHint[] {
	if (!Array.isArray(rawHeaders)) return []
	const hints: McpCatalogHeaderHint[] = []
	const seen = new Set<string>()
	for (const item of rawHeaders) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) continue
		const record = item as Record<string, unknown>
		const name = typeof record.name === 'string' ? record.name.trim() : ''
		if (!name || !HTTP_HEADER_NAME_PATTERN.test(name)) continue
		const key = name.toLowerCase()
		if (seen.has(key)) continue
		seen.add(key)
		const description =
			typeof record.description === 'string' && record.description.trim()
				? record.description.trim()
				: null
		hints.push({
			name,
			description,
			isSecret: Boolean(record.isSecret),
			isRequired: Boolean(record.isRequired),
		})
	}
	return hints
}

function isExcludedIntermediary(url: string): boolean {
	try {
		const host = new URL(url).hostname.toLowerCase()
		return EXCLUDED_INTERMEDIARY_HOSTS.some(
			(domain) => host === domain || host.endsWith(`.${domain}`),
		)
	} catch {
		return true
	}
}

interface RegistryRemote {
	type: 'streamable-http' | 'sse'
	url: string
	headers: McpCatalogHeaderHint[]
}

function pickBestRemote(rawRemotes: unknown, hareHosts: readonly string[]): RegistryRemote | null {
	if (!Array.isArray(rawRemotes)) return null
	const valid: RegistryRemote[] = []
	for (const remote of rawRemotes) {
		if (!remote || typeof remote !== 'object' || Array.isArray(remote)) continue
		const rec = remote as Record<string, unknown>
		const type = rec.type
		if (type !== 'streamable-http' && type !== 'sse') continue
		const url = typeof rec.url === 'string' ? rec.url.trim() : ''
		if (!url) continue
		if (mcpUrlProblem(url, { hareHosts }) !== null) continue
		if (isExcludedIntermediary(url)) continue
		valid.push({
			type,
			url,
			headers: extractHeaderHints(rec.headers),
		})
	}
	if (valid.length === 0) return null
	return valid.find((r) => r.type === 'streamable-http') ?? valid[0]
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Normalizes one item from `/v0/servers` into a `McpCatalogEntry`, or `null` if local/stdio-only/invalid. */
export function normalizeRegistryServer(
	item: unknown,
	hareHosts: readonly string[] = [],
): { entry: McpCatalogEntry; isLatest: boolean } | null {
	if (!isRecord(item)) return null
	const server = isRecord(item.server) ? item.server : item
	const meta = isRecord(item._meta) ? item._meta['io.modelcontextprotocol.registry/official'] : null
	const officialMeta = isRecord(meta) ? meta : null
	if (officialMeta?.status === 'deleted') return null

	const id = typeof server.name === 'string' ? server.name.trim() : ''
	if (!id) return null

	const remote = pickBestRemote(server.remotes, hareHosts)
	if (!remote) return null

	const title =
		typeof server.title === 'string' && server.title.trim()
			? server.title.trim()
			: id.includes('/')
				? (id.split('/').pop() ?? id)
				: id
	const description = typeof server.description === 'string' ? server.description.trim() : ''
	const websiteUrl =
		typeof server.websiteUrl === 'string' && /^https?:\/\//.test(server.websiteUrl)
			? server.websiteUrl.trim()
			: null
	const repo = isRecord(server.repository) ? server.repository : null
	const repositoryUrl =
		repo && typeof repo.url === 'string' && /^https?:\/\//.test(repo.url) ? repo.url.trim() : null

	return {
		entry: {
			id,
			name: suggestMcpServerName(id),
			title,
			description,
			url: remote.url,
			transport: remote.type,
			headers: remote.headers,
			websiteUrl,
			repositoryUrl,
			source: 'registry',
		},
		isLatest: officialMeta?.isLatest === true,
	}
}

export function filterCatalogEntries(
	entries: readonly McpCatalogEntry[],
	query?: string,
): McpCatalogEntry[] {
	const trimmed = query?.trim().toLowerCase()
	if (!trimmed) return [...entries]
	return entries.filter((entry) => {
		const haystack = `${entry.id} ${entry.name} ${entry.title} ${entry.description}`.toLowerCase()
		return haystack.includes(trimmed)
	})
}

interface CacheBucket {
	expiresAt: number
	entries: McpCatalogEntry[]
}

const catalogCache = new Map<string, CacheBucket>()

/** Clears the in-memory MCP catalog cache (primarily for tests). */
export function clearMcpCatalogCache(): void {
	catalogCache.clear()
}

function readCache(key: string, now: number): McpCatalogEntry[] | null {
	const hit = catalogCache.get(key)
	if (!hit) return null
	if (now >= hit.expiresAt) {
		catalogCache.delete(key)
		return null
	}
	return hit.entries
}

function writeCache(key: string, entries: McpCatalogEntry[], now: number): void {
	if (catalogCache.size >= CATALOG_CACHE_MAX_ENTRIES) {
		const oldestKey = catalogCache.keys().next().value
		if (oldestKey !== undefined) catalogCache.delete(oldestKey)
	}
	catalogCache.set(key, { expiresAt: now + CATALOG_CACHE_TTL_MS, entries })
}

async function fetchRegistryServers(options: {
	query?: string
	limit: number
	hareHosts: readonly string[]
	fetchImpl: typeof fetch
}): Promise<McpCatalogEntry[]> {
	const url = new URL(MCP_REGISTRY_BASE_URL)
	// Over-fetch because many registry servers are stdio/package-only or older versions.
	const upstreamLimit = Math.min(100, Math.max(options.limit * 3, 50))
	url.searchParams.set('limit', String(upstreamLimit))
	if (options.query) {
		url.searchParams.set('search', options.query)
	}

	const controller = new AbortController()
	const timer = setTimeout(() => controller.abort(), REGISTRY_TIMEOUT_MS)
	try {
		const res = await options.fetchImpl(url.toString(), {
			headers: { accept: 'application/json' },
			signal: controller.signal,
		})
		if (!res.ok) {
			throw new Error(`Registry returned ${res.status}`)
		}
		const data = (await res.json()) as { servers?: unknown[] }
		const rawList = Array.isArray(data?.servers) ? data.servers : []
		const byId = new Map<string, { entry: McpCatalogEntry; isLatest: boolean }>()
		for (const item of rawList) {
			const normalized = normalizeRegistryServer(item, options.hareHosts)
			if (!normalized) continue
			const existing = byId.get(normalized.entry.id)
			if (!existing || (!existing.isLatest && normalized.isLatest)) {
				byId.set(normalized.entry.id, normalized)
			}
		}
		return Array.from(byId.values()).map((item) => item.entry)
	} finally {
		clearTimeout(timer)
	}
}

export const listMcpCatalogOp = defineOperation({
	name: 'listMcpCatalog',
	summary: 'Browse free remote MCP servers from the Official MCP Registry and curated defaults',
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/mcp/catalog' },
	input: ListMcpCatalogQuery,
	output: ListMcpCatalogOutput,
	run: async (ctx, input) => {
		const query = input.q?.trim() || undefined
		const limit = input.limit ?? DEFAULT_LIMIT
		const hareHosts = ctx.hareHosts ?? []
		const curatedMatches = filterCatalogEntries(CURATED_MCP_CATALOG, query).filter(
			(entry) => mcpUrlProblem(entry.url, { hareHosts }) === null,
		)

		const now = ctx.now?.() ?? Date.now()
		const customFetch = ctx.fetch as typeof fetch | undefined
		const cacheKey = `${query ?? ''}:${limit}:${hareHosts.join(',')}`
		let registryEntries: McpCatalogEntry[] | null = customFetch ? null : readCache(cacheKey, now)
		let degraded = false

		if (!registryEntries) {
			try {
				registryEntries = await fetchRegistryServers({
					query,
					limit,
					hareHosts,
					fetchImpl: customFetch ?? fetch,
				})
				if (!customFetch) {
					writeCache(cacheKey, registryEntries, now)
				}
			} catch {
				registryEntries = []
				degraded = true
			}
		}

		// Merge curated first, then registry entries deduplicated by URL and id.
		const seenUrls = new Set(curatedMatches.map((e) => e.url))
		const seenIds = new Set(curatedMatches.map((e) => e.id))
		const merged: McpCatalogEntry[] = [...curatedMatches]
		for (const entry of registryEntries) {
			if (merged.length >= limit) break
			if (seenUrls.has(entry.url) || seenIds.has(entry.id)) continue
			seenUrls.add(entry.url)
			seenIds.add(entry.id)
			merged.push(entry)
		}

		return {
			entries: merged.slice(0, limit),
			degraded,
		}
	},
})
