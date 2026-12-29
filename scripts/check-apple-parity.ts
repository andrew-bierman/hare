#!/usr/bin/env bun
/**
 * Structural web-to-native parity gate.
 *
 * Enumerates every route in `apps/web/src/routes` and verifies it is either:
 *   1. Mapped to at least one existing SwiftUI view under `apps/apple/`, or
 *   2. Explicitly allowlisted in `docs/apple-parity-allowlist.json` with a reason
 *      (and an issue reference when `kind === "gap"`).
 *
 * Usage:
 *   bun scripts/check-apple-parity.ts
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const DEFAULT_ROUTES_DIR = 'apps/web/src/routes'
const DEFAULT_MANIFEST_PATH = 'docs/apple-parity-allowlist.json'

export type AllowlistKind = 'web-only' | 'gap' | 'layout' | 'server-endpoint'

export interface NativeMapping {
	nativeViews: string[]
	notes?: string
}

export interface AllowlistEntry {
	kind: AllowlistKind
	reason: string
	issue?: string
}

export interface ParityManifest {
	mappings: Record<string, NativeMapping>
	allowlist: Record<string, AllowlistEntry>
}

export interface ParityCheckResult {
	ok: boolean
	routesChecked: number
	mappedCount: number
	allowlistedCount: number
	errors: string[]
}

const VALID_KINDS = new Set<AllowlistKind>(['web-only', 'gap', 'layout', 'server-endpoint'])

export function listWebRoutes(routesDir: string, prefix = ''): string[] {
	if (!existsSync(routesDir)) {
		return []
	}
	const out: string[] = []
	for (const entry of readdirSync(routesDir).sort()) {
		const full = path.join(routesDir, entry)
		const rel = prefix ? `${prefix}/${entry}` : entry
		if (statSync(full).isDirectory()) {
			out.push(...listWebRoutes(full, rel))
		} else if (entry.endsWith('.ts') || entry.endsWith('.tsx')) {
			out.push(rel)
		}
	}
	return out
}

export function checkAppleParity(options?: {
	root?: string
	routesDir?: string
	manifestPath?: string
}): ParityCheckResult {
	const root = options?.root ?? ROOT
	const routesDir = path.resolve(root, options?.routesDir ?? DEFAULT_ROUTES_DIR)
	const manifestPath = path.resolve(root, options?.manifestPath ?? DEFAULT_MANIFEST_PATH)
	const errors: string[] = []

	if (!existsSync(routesDir)) {
		return {
			ok: false,
			routesChecked: 0,
			mappedCount: 0,
			allowlistedCount: 0,
			errors: [`Web routes directory not found: ${routesDir}`],
		}
	}

	if (!existsSync(manifestPath)) {
		return {
			ok: false,
			routesChecked: 0,
			mappedCount: 0,
			allowlistedCount: 0,
			errors: [`Parity manifest not found: ${manifestPath}`],
		}
	}

	let manifest: ParityManifest
	try {
		manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as ParityManifest
	} catch (error) {
		return {
			ok: false,
			routesChecked: 0,
			mappedCount: 0,
			allowlistedCount: 0,
			errors: [
				`Failed to parse parity manifest (${manifestPath}): ${error instanceof Error ? error.message : String(error)}`,
			],
		}
	}

	const mappings = manifest.mappings ?? {}
	const allowlist = manifest.allowlist ?? {}
	const discoveredRoutes = listWebRoutes(routesDir)
	const discoveredSet = new Set(discoveredRoutes)

	for (const route of discoveredRoutes) {
		const hasMapping = Object.hasOwn(mappings, route)
		const hasAllowlist = Object.hasOwn(allowlist, route)

		if (!hasMapping && !hasAllowlist) {
			errors.push(
				`Unmapped web route "${route}": add a native view mapping under "mappings" or an explicit "allowlist" entry with a reason in ${DEFAULT_MANIFEST_PATH}.`,
			)
		} else if (hasMapping && hasAllowlist) {
			errors.push(`Route "${route}" appears in both "mappings" and "allowlist".`)
		}
	}

	for (const [route, mapping] of Object.entries(mappings)) {
		if (!discoveredSet.has(route)) {
			errors.push(`Stale mapping for missing web route "${route}" in ${DEFAULT_MANIFEST_PATH}.`)
			continue
		}
		if (!Array.isArray(mapping.nativeViews) || mapping.nativeViews.length === 0) {
			errors.push(`Mapping for "${route}" must specify at least one native view in "nativeViews".`)
			continue
		}
		for (const viewPath of mapping.nativeViews) {
			if (!viewPath.startsWith('apps/apple/')) {
				errors.push(`Native view "${viewPath}" for route "${route}" must be under apps/apple/.`)
				continue
			}
			if (!existsSync(path.resolve(root, viewPath))) {
				errors.push(`Native view "${viewPath}" referenced by route "${route}" does not exist.`)
			}
		}
	}

	for (const [route, entry] of Object.entries(allowlist)) {
		if (!discoveredSet.has(route)) {
			errors.push(
				`Stale allowlist entry for missing web route "${route}" in ${DEFAULT_MANIFEST_PATH}.`,
			)
			continue
		}
		if (!VALID_KINDS.has(entry.kind)) {
			errors.push(
				`Allowlist entry for "${route}" has invalid kind "${String(entry.kind)}". Expected one of: ${[...VALID_KINDS].join(', ')}.`,
			)
		}
		if (typeof entry.reason !== 'string' || entry.reason.trim().length === 0) {
			errors.push(`Allowlist entry for "${route}" must include a non-empty "reason".`)
		}
		if (entry.kind === 'gap' && (!entry.issue || !/^#\d+$/.test(entry.issue.trim()))) {
			errors.push(
				`Allowlist gap entry for "${route}" must reference a tracking issue (e.g. "#693").`,
			)
		}
	}

	return {
		ok: errors.length === 0,
		routesChecked: discoveredRoutes.length,
		mappedCount: Object.keys(mappings).length,
		allowlistedCount: Object.keys(allowlist).length,
		errors,
	}
}

if (import.meta.main) {
	const result = checkAppleParity()
	if (!result.ok) {
		console.error(`FAIL: Apple parity check found ${result.errors.length} issue(s):`)
		for (const error of result.errors) {
			console.error(`  - ${error}`)
		}
		process.exit(1)
	}
	console.log(
		`OK: ${result.routesChecked} web routes verified (${result.mappedCount} native-mapped, ${result.allowlistedCount} allowlisted)`,
	)
}
