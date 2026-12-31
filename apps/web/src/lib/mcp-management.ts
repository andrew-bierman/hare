// Pure helpers for MCP fleet health diagnostics, catalog filtering, URL slugging, and Connected Apps filtering.
import type { AgentDefinition, McpServerStatus, McpTransportType } from '@hare/definition'
import type { McpCatalogEntry } from '@/lib/mcp-catalog'
import { uniqueMcpServerName } from '@/lib/mcp-catalog'

type McpServerConfig = AgentDefinition['mcp']['servers'][number]

export interface McpFleetSummary {
	total: number
	saved: number
	unsaved: number
	connected: number
	needsAuth: number
	connecting: number
	failed: number
	totalTools: number
}

export interface FailedMcpServer {
	name: string
	error: string | null
}

export type McpCatalogSourceFilter = 'all' | 'curated' | 'registry'
export type McpCatalogAuthFilter = 'all' | 'no-auth' | 'requires-auth'
export type McpCatalogTransportFilter = 'all' | McpTransportType

export interface McpCatalogFilter {
	source: McpCatalogSourceFilter
	auth: McpCatalogAuthFilter
	transport: McpCatalogTransportFilter
}

export const DEFAULT_MCP_CATALOG_FILTER: McpCatalogFilter = {
	source: 'all',
	auth: 'all',
	transport: 'all',
}

export interface McpCatalogFacetCounts {
	total: number
	curated: number
	registry: number
	noAuth: number
	requiresAuth: number
}

export interface ConnectedAppLike {
	consentId: string
	clientId: string
	clientName: string | null
	clientDisabled: boolean
	organizationName: string | null
	scopes: readonly string[]
	updatedAt: string
}

export interface ConnectedAppsSummary {
	total: number
	active: number
	disabled: number
	uniqueScopes: string[]
}

const GENERIC_SUBDOMAINS = new Set([
	'mcp',
	'api',
	'www',
	'app',
	'apps',
	'server',
	'remote',
	'connect',
	'gateway',
	'edge',
	'cloud',
])

/** Summarizes live health, unsaved edits, and total exposed tools for an agent's MCP server fleet. */
export function summarizeMcpFleet(input: {
	servers: readonly McpServerConfig[]
	saved: readonly McpServerConfig[]
	statuses?: readonly McpServerStatus[]
}): McpFleetSummary {
	const savedByName = new Map(input.saved.map((s) => [s.name, s]))
	const statusByName = new Map((input.statuses ?? []).map((s) => [s.name, s]))

	let saved = 0
	let unsaved = 0
	let connected = 0
	let needsAuth = 0
	let connecting = 0
	let failed = 0
	let totalTools = 0

	for (const server of input.servers) {
		const savedMatch = savedByName.get(server.name)
		const isSaved =
			savedMatch !== undefined &&
			savedMatch.url === server.url &&
			savedMatch.transport === server.transport
		if (!isSaved) {
			unsaved += 1
			continue
		}
		saved += 1
		const status = statusByName.get(server.name)
		if (!status) continue
		if (typeof status.toolCount === 'number' && status.toolCount > 0) {
			totalTools += status.toolCount
		}
		switch (status.state) {
			case 'ready':
			case 'connected':
				connected += 1
				break
			case 'authenticating':
				needsAuth += 1
				break
			case 'failed':
			case 'rejected':
				failed += 1
				break
			case 'disconnected':
				break
			default:
				connecting += 1
				break
		}
	}

	return {
		total: input.servers.length,
		saved,
		unsaved,
		connected,
		needsAuth,
		connecting,
		failed,
		totalTools,
	}
}

/** Derives a valid, collision-free Hare MCP server slug from an HTTPS URL. */
export function suggestMcpServerNameFromUrl(
	rawUrl: string,
	taken: readonly string[] = [],
): string | null {
	const trimmed = rawUrl.trim()
	if (!/^https:\/\/[^/\s]+/i.test(trimmed)) return null
	let parsed: URL
	try {
		parsed = new URL(trimmed)
	} catch {
		return null
	}
	if (parsed.protocol !== 'https:') return null
	const labels = parsed.hostname
		.toLowerCase()
		.split('.')
		.filter((part) => part.length > 0)
	if (labels.length === 0) return null

	// Drop the TLD when there are at least 2 labels (e.g. mcp.linear.app -> ['mcp', 'linear']).
	const candidates = labels.length >= 2 ? labels.slice(0, -1) : labels
	const meaningful =
		candidates.find((label) => !GENERIC_SUBDOMAINS.has(label)) ?? candidates[0] ?? 'server'
	const normalized = meaningful
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.replace(/-{2,}/g, '-')

	const validStart = /^[a-z]/.test(normalized)
		? normalized
		: normalized
			? `s-${normalized}`
			: 'mcp-server'

	return uniqueMcpServerName(validStart, taken)
}

/** Validates external documentation or repository links so only safe http(s) URLs become anchors. */
export function safeExternalHttpUrl(rawUrl: string | null | undefined): string | null {
	if (!rawUrl) return null
	try {
		const url = new URL(rawUrl)
		if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
		return url.toString()
	} catch {
		return null
	}
}

/** Computes facet counts across the current MCP catalog results. */
export function countMcpCatalogFacets(entries: readonly McpCatalogEntry[]): McpCatalogFacetCounts {
	let curated = 0
	let registry = 0
	let noAuth = 0
	let requiresAuth = 0
	for (const entry of entries) {
		if (entry.source === 'curated') curated += 1
		else registry += 1
		if (entry.requiresAuth) requiresAuth += 1
		else noAuth += 1
	}
	return {
		total: entries.length,
		curated,
		registry,
		noAuth,
		requiresAuth,
	}
}

/** Filters MCP catalog entries by source, auth requirement, and transport. */
export function filterMcpCatalogEntries(
	entries: readonly McpCatalogEntry[],
	filter: McpCatalogFilter,
): McpCatalogEntry[] {
	return entries.filter((entry) => {
		if (filter.source !== 'all' && entry.source !== filter.source) return false
		if (filter.auth === 'no-auth' && entry.requiresAuth) return false
		if (filter.auth === 'requires-auth' && !entry.requiresAuth) return false
		if (filter.transport !== 'all' && entry.transport !== filter.transport) return false
		return true
	})
}

/** Summarizes authorized external MCP apps and their distinct granted scopes. */
export function summarizeConnectedApps(apps: readonly ConnectedAppLike[]): ConnectedAppsSummary {
	let active = 0
	let disabled = 0
	const scopeSet = new Set<string>()
	for (const app of apps) {
		if (app.clientDisabled) disabled += 1
		else active += 1
		for (const scope of app.scopes) {
			scopeSet.add(scope)
		}
	}
	return {
		total: apps.length,
		active,
		disabled,
		uniqueScopes: [...scopeSet].sort(),
	}
}

/** Filters authorized connected apps by free-text query, scope chip, and enabled/disabled status. */
export function filterConnectedApps<T extends ConnectedAppLike>(
	apps: readonly T[],
	options: {
		query?: string
		scope?: string | null
		status?: 'all' | 'active' | 'disabled'
		scopeLabel?: (scope: string) => string
	},
): T[] {
	const needle = (options.query ?? '').trim().toLowerCase()
	const scopeFilter = options.scope ?? null
	const statusFilter = options.status ?? 'all'
	const labelOf = options.scopeLabel ?? ((s: string) => s)

	return apps.filter((app) => {
		if (statusFilter === 'active' && app.clientDisabled) return false
		if (statusFilter === 'disabled' && !app.clientDisabled) return false
		if (scopeFilter && !app.scopes.includes(scopeFilter)) return false
		if (!needle) return true
		const nameMatch = (app.clientName ?? '').toLowerCase().includes(needle)
		const idMatch = app.clientId.toLowerCase().includes(needle)
		const orgMatch = (app.organizationName ?? '').toLowerCase().includes(needle)
		const scopeMatch = app.scopes.some(
			(s) => s.toLowerCase().includes(needle) || labelOf(s).toLowerCase().includes(needle),
		)
		return nameMatch || idMatch || orgMatch || scopeMatch
	})
}

/** Saved MCP servers whose live status is failed or rejected, paired with any saved error text. */
export function deriveFailedMcpServers(options: {
	saved: readonly McpServerConfig[]
	statuses?: readonly McpServerStatus[]
}): FailedMcpServer[] {
	if (!options.statuses || options.statuses.length === 0) return []
	const statusByName = new Map(options.statuses.map((s) => [s.name, s]))
	const failed: FailedMcpServer[] = []
	for (const server of options.saved) {
		const status = statusByName.get(server.name)
		if (!status) continue
		if (status.state === 'failed' || status.state === 'rejected') {
			failed.push({
				name: server.name,
				error: status.error ?? null,
			})
		}
	}
	return failed
}
