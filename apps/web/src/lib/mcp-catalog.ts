// Client helpers for browsing the free MCP Catalog via Eden `/api/v1/mcp/catalog`.
import type { McpCatalogEntry, McpCatalogHeaderHint } from '@hare/core'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export type { McpCatalogEntry, McpCatalogHeaderHint }

export type McpCatalogResponse = {
	entries: McpCatalogEntry[]
	degraded: boolean
}

export const mcpCatalogQueryKey = (query: string) => ['mcp-catalog', query.trim()] as const

export const mcpCatalogQuery = (query: string, limit = 24) =>
	queryOptions({
		queryKey: [...mcpCatalogQueryKey(query), limit] as const,
		queryFn: async (): Promise<McpCatalogResponse> => {
			const { v1 } = await apiClient()
			const trimmed = query.trim()
			return unwrap(
				await v1.mcp.catalog.get({
					query: {
						q: trimmed || undefined,
						limit,
					},
				}),
			)
		},
		staleTime: 60_000,
	})

/** Picks a unique Hare-compatible MCP server name (`<= 32` chars) given already-configured names. */
export function uniqueMcpServerName(suggested: string, taken: readonly string[]): string {
	const base = suggested.slice(0, 32).replace(/-+$/, '') || 'mcp-server'
	const takenSet = new Set(taken)
	if (!takenSet.has(base)) return base
	for (let i = 2; i < 100; i += 1) {
		const suffix = `-${i}`
		const candidate = `${base.slice(0, 32 - suffix.length).replace(/-+$/, '')}${suffix}`
		if (!takenSet.has(candidate)) return candidate
	}
	return `${base.slice(0, 24)}-${Date.now().toString(36).slice(-7)}`
}
