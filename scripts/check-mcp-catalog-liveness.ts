#!/usr/bin/env bun
/**
 * Liveness probe for curated MCP catalog entries (`packages/core/src/mcp-catalog-curated.ts`).
 *
 * Sends a lightweight MCP `initialize` POST to each curated endpoint and verifies it responds
 * with HTTP 200 (or 401/403 when OAuth/auth is required) rather than 404/5xx/network error.
 *
 * Usage:
 *   bun scripts/check-mcp-catalog-liveness.ts
 */
import { CURATED_MCP_CATALOG } from '../packages/core/src/mcp-catalog-curated'

const PROBE_TIMEOUT_MS = 8_000

const INITIALIZE_BODY = JSON.stringify({
	jsonrpc: '2.0',
	id: 1,
	method: 'initialize',
	params: {
		protocolVersion: '2025-03-26',
		capabilities: {},
		clientInfo: { name: 'hare-catalog-probe', version: '1.0.0' },
	},
})

export interface ProbeResult {
	id: string
	url: string
	ok: boolean
	status: number | null
	error?: string
}

export async function probeCatalogEntry(
	entry: { id: string; url: string; requiresAuth?: boolean },
	fetchImpl: typeof fetch = fetch,
): Promise<ProbeResult> {
	try {
		const res = await fetchImpl(entry.url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				Accept: 'application/json, text/event-stream',
			},
			body: INITIALIZE_BODY,
			signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		})
		const allowedStatuses = entry.requiresAuth ? new Set([200, 401, 403]) : new Set([200])
		if (allowedStatuses.has(res.status)) {
			return { id: entry.id, url: entry.url, ok: true, status: res.status }
		}
		return {
			id: entry.id,
			url: entry.url,
			ok: false,
			status: res.status,
			error: `Unexpected HTTP ${res.status}`,
		}
	} catch (error) {
		return {
			id: entry.id,
			url: entry.url,
			ok: false,
			status: null,
			error: error instanceof Error ? error.message : String(error),
		}
	}
}

if (import.meta.main) {
	const results = await Promise.all(CURATED_MCP_CATALOG.map((entry) => probeCatalogEntry(entry)))
	const failures = results.filter((r) => !r.ok)
	for (const r of results) {
		const mark = r.ok ? 'OK  ' : 'FAIL'
		console.log(
			`${mark} [${r.status ?? 'ERR'}] ${r.id} (${r.url})${r.error ? ` — ${r.error}` : ''}`,
		)
	}
	if (failures.length > 0) {
		console.error(`\n${failures.length} curated MCP catalog endpoint(s) failed liveness probe.`)
		process.exit(1)
	}
	console.log(`\nAll ${results.length} curated MCP catalog endpoints are live.`)
}
