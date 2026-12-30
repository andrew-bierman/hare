// Free, zero-subscription MCP Catalog backed by the Official MCP Registry plus a curated
// fallback list of first-party and public remote MCP servers that Hare can connect to directly.
import { mcpUrlProblem, normalizeMcpHost } from '@hare/definition'
import * as z from 'zod'
import { CURATED_MCP_CATALOG } from './mcp-catalog-curated'
import { defineOperation } from './operation'

export { CURATED_MCP_CATALOG }

export const MCP_REGISTRY_BASE_URL = 'https://registry.modelcontextprotocol.io/v0/servers'
const REGISTRY_TIMEOUT_MS = 5_000
const CATALOG_CACHE_TTL_MS = 5 * 60 * 1_000
const CATALOG_CACHE_MAX_ENTRIES = 50
const DEFAULT_LIMIT = 60
const MAX_LIMIT = 100

/** Paid, sunset, or intermediary proxy hosts that should not be surfaced as direct MCP endpoints. */
const EXCLUDED_INTERMEDIARY_HOSTS = [
	'composio.dev',
	'mcp.composio.dev',
	'server.smithery.ai',
	'run.tools',
	'api.universalmcp.app',
	'mcp.agentapigate.ai',
] as const

const HTTP_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const NON_ALNUM_SPLIT_RE = /[^a-z0-9]+/
const LEADING_ALPHA_RE = /^[a-z]/
const HTTP_OR_HTTPS_RE = /^https?:\/\//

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
	requiresAuth: z.boolean().optional(),
	category: z.string().optional(),
})
export type McpCatalogEntry = z.infer<typeof McpCatalogEntrySchema>

export const ListMcpCatalogQuery = z.object({
	q: z.string().trim().max(200).optional(),
	category: z.string().trim().max(50).optional(),
	limit: z.coerce.number().int().min(1).max(MAX_LIMIT).optional().default(DEFAULT_LIMIT),
})
export type ListMcpCatalogQuery = z.infer<typeof ListMcpCatalogQuery>

export const ListMcpCatalogOutput = z.object({
	entries: z.array(McpCatalogEntrySchema),
	degraded: z.boolean(),
})
export type ListMcpCatalogOutput = z.infer<typeof ListMcpCatalogOutput>

function trimTrailingHyphens(value: string): string {
	let end = value.length
	while (end > 0 && value.charCodeAt(end - 1) === 45) end--
	return end === value.length ? value : value.slice(0, end)
}

/** Converts a registry server identifier (e.g. `ac.colleague/meeting-polls`) into a valid Hare MCP name. */
export function suggestMcpServerName(rawId: string): string {
	const slash = rawId.lastIndexOf('/')
	const tail = slash === -1 ? rawId : rawId.slice(slash + 1)
	let slug = tail.toLowerCase().split(NON_ALNUM_SPLIT_RE).filter(Boolean).join('-')
	if (!slug || !LEADING_ALPHA_RE.test(slug)) {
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

/** Extracts the lowercased hostname from an already-validated `https://` URL without a second `new URL()`. */
function extractHttpsHostname(url: string): string {
	const start = url.indexOf('://')
	if (start === -1) return ''
	const hostStart = start + 3
	let hostEnd = url.length
	for (let i = hostStart; i < url.length; i++) {
		const code = url.charCodeAt(i)
		// '/', ':', '?', '#'
		if (code === 47 || code === 58 || code === 63 || code === 35) {
			hostEnd = i
			break
		}
	}
	if (hostEnd > hostStart && url.charCodeAt(hostEnd - 1) === 46) {
		hostEnd -= 1
	}
	return url.slice(hostStart, hostEnd).toLowerCase()
}

function isExcludedIntermediaryHost(host: string): boolean {
	if (!host) return true
	return EXCLUDED_INTERMEDIARY_HOSTS.some(
		(domain) => host === domain || host.endsWith(`.${domain}`),
	)
}

interface RegistryRemote {
	type: 'streamable-http' | 'sse'
	url: string
	headers: McpCatalogHeaderHint[]
}

function pickBestRemote(rawRemotes: unknown, hareHosts: readonly string[]): RegistryRemote | null {
	if (!Array.isArray(rawRemotes)) return null
	let fallbackSseUrl: string | null = null
	let fallbackSseHeaders: unknown = undefined
	for (const remote of rawRemotes) {
		if (!remote || typeof remote !== 'object' || Array.isArray(remote)) continue
		const rec = remote as Record<string, unknown>
		const type = rec.type
		if (type !== 'streamable-http' && type !== 'sse') continue
		if (type === 'sse' && fallbackSseUrl !== null) continue
		const url = typeof rec.url === 'string' ? rec.url.trim() : ''
		if (!url) continue
		if (mcpUrlProblem(url, { hareHosts }) !== null) continue
		if (isExcludedIntermediaryHost(extractHttpsHostname(url))) continue
		if (type === 'streamable-http') {
			return {
				type: 'streamable-http',
				url,
				headers: extractHeaderHints(rec.headers),
			}
		}
		fallbackSseUrl = url
		fallbackSseHeaders = rec.headers
	}
	if (fallbackSseUrl === null) return null
	return {
		type: 'sse',
		url: fallbackSseUrl,
		headers: extractHeaderHints(fallbackSseHeaders),
	}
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
				? id.slice(id.lastIndexOf('/') + 1) || id
				: id
	const description = typeof server.description === 'string' ? server.description.trim() : ''
	const websiteUrl =
		typeof server.websiteUrl === 'string' && HTTP_OR_HTTPS_RE.test(server.websiteUrl)
			? server.websiteUrl.trim()
			: null
	const repo = isRecord(server.repository) ? server.repository : null
	const repositoryUrl =
		repo && typeof repo.url === 'string' && HTTP_OR_HTTPS_RE.test(repo.url) ? repo.url.trim() : null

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

interface CuratedCatalogIndexEntry {
	readonly entry: McpCatalogEntry
	readonly haystack: string
	readonly hostname: string
	readonly lowerCategory: string | undefined
	readonly urlKey: string
}

let curatedCatalogIndex: readonly CuratedCatalogIndexEntry[] | null = null

function getCuratedCatalogIndex(): readonly CuratedCatalogIndexEntry[] {
	curatedCatalogIndex ??= CURATED_MCP_CATALOG.map((entry) => ({
		entry,
		haystack: `${entry.id} ${entry.name} ${entry.title} ${entry.description}`.toLowerCase(),
		hostname: extractHttpsHostname(entry.url),
		lowerCategory: entry.category?.toLowerCase(),
		urlKey: normalizeUrlKey(entry.url),
	}))
	return curatedCatalogIndex
}

export function filterCatalogEntries(
	entries: readonly McpCatalogEntry[],
	query?: string,
): McpCatalogEntry[] {
	const trimmed = query?.trim().toLowerCase()
	if (!trimmed) return [...entries]
	if (entries === CURATED_MCP_CATALOG) {
		const index = getCuratedCatalogIndex()
		const matches: McpCatalogEntry[] = []
		for (let i = 0; i < index.length; i++) {
			const item = index[i]!
			if (item.haystack.includes(trimmed)) matches.push(item.entry)
		}
		return matches
	}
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
const inflightCatalogFetches = new Map<string, Promise<McpCatalogEntry[]>>()

/** Clears the in-memory MCP catalog cache (primarily for tests). */
export function clearMcpCatalogCache(): void {
	catalogCache.clear()
	inflightCatalogFetches.clear()
}

function readCache(key: string, now: number): McpCatalogEntry[] | null {
	const hit = catalogCache.get(key)
	if (!hit) return null
	if (now >= hit.expiresAt) {
		catalogCache.delete(key)
		return null
	}
	// Promote hit to most-recently-used position.
	catalogCache.delete(key)
	catalogCache.set(key, hit)
	return hit.entries
}

function writeCache(key: string, entries: McpCatalogEntry[], now: number): void {
	if (catalogCache.has(key)) {
		catalogCache.delete(key)
	} else if (catalogCache.size >= CATALOG_CACHE_MAX_ENTRIES) {
		const oldestKey = catalogCache.keys().next().value
		if (oldestKey !== undefined) catalogCache.delete(oldestKey)
	}
	catalogCache.set(key, { expiresAt: now + CATALOG_CACHE_TTL_MS, entries })
}

function computeUpstreamLimit(limit: number): number {
	return Math.min(100, Math.max(limit * 3, 50))
}

async function fetchRegistryServers(options: {
	query?: string
	upstreamLimit: number
	hareHosts: readonly string[]
	fetchImpl: typeof fetch
}): Promise<McpCatalogEntry[]> {
	const url = new URL(MCP_REGISTRY_BASE_URL)
	// Over-fetch because many registry servers are stdio/package-only or older versions.
	url.searchParams.set('limit', String(options.upstreamLimit))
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
		return Array.from(byId.values(), (item) => item.entry)
	} finally {
		clearTimeout(timer)
	}
}

function normalizeUrlKey(raw: string): string {
	let end = raw.length
	while (end > 0 && raw.charCodeAt(end - 1) === 47) end--
	return (end === raw.length ? raw : raw.slice(0, end)).toLowerCase()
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
		const lowerQuery = query?.toLowerCase()
		const category = input.category?.trim().toLowerCase() || undefined
		const limit = input.limit ?? DEFAULT_LIMIT
		const hareHosts = ctx.hareHosts ?? []
		const ownedHosts = hareHosts.length > 0 ? hareHosts.map(normalizeMcpHost).filter(Boolean) : null

		const merged: McpCatalogEntry[] = []
		const seenUrls = new Set<string>()
		const seenIds = new Set<string>()
		for (const item of getCuratedCatalogIndex()) {
			if (lowerQuery && !item.haystack.includes(lowerQuery)) continue
			if (category && item.lowerCategory !== category) continue
			if (
				ownedHosts &&
				ownedHosts.some((owned) => item.hostname === owned || item.hostname.endsWith(`.${owned}`))
			) {
				continue
			}
			merged.push(item.entry)
			seenUrls.add(item.urlKey)
			seenIds.add(item.entry.id)
		}

		const now = ctx.now?.() ?? Date.now()
		const customFetch = ctx.fetch as typeof fetch | undefined
		const upstreamLimit = computeUpstreamLimit(limit)
		const cacheKey = `${query ?? ''}:${upstreamLimit}:${ownedHosts ? ownedHosts.join(',') : ''}`
		let registryEntries: McpCatalogEntry[] | null = customFetch ? null : readCache(cacheKey, now)
		let degraded = false

		if (!registryEntries) {
			try {
				if (customFetch) {
					registryEntries = await fetchRegistryServers({
						query,
						upstreamLimit,
						hareHosts,
						fetchImpl: customFetch,
					})
				} else {
					let pending = inflightCatalogFetches.get(cacheKey)
					if (!pending) {
						const request = fetchRegistryServers({
							query,
							upstreamLimit,
							hareHosts,
							fetchImpl: fetch,
						}).then((fetched) => {
							writeCache(cacheKey, fetched, ctx.now?.() ?? Date.now())
							return fetched
						})
						pending = request.finally(() => {
							if (inflightCatalogFetches.get(cacheKey) === pending) {
								inflightCatalogFetches.delete(cacheKey)
							}
						})
						inflightCatalogFetches.set(cacheKey, pending)
					}
					registryEntries = await pending
				}
			} catch {
				registryEntries = []
				degraded = true
			}
		}

		// Merge curated first, then registry entries deduplicated by normalized URL and id.
		for (const entry of registryEntries) {
			if (merged.length >= limit) break
			const urlKey = normalizeUrlKey(entry.url)
			if (seenUrls.has(urlKey) || seenIds.has(entry.id)) continue
			seenUrls.add(urlKey)
			seenIds.add(entry.id)
			merged.push(entry)
		}

		return {
			entries: merged.length > limit ? merged.slice(0, limit) : merged,
			degraded,
		}
	},
})
