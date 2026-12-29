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
import { SETTINGS_LAYOUT } from '../packages/definition/src/settings-layout'
import { buildSettingsSpec } from '../packages/definition/src/settings-spec'
import {
	defaultDefinition,
	fakeCatalog,
	sent,
} from '../packages/definition/src/settings-spec.example'

const ROOT = path.resolve(import.meta.dirname, '..')
const DEFAULT_ROUTES_DIR = 'apps/web/src/routes'
const DEFAULT_MANIFEST_PATH = 'docs/apple-parity-allowlist.json'

export type AllowlistKind = 'web-only' | 'gap' | 'layout' | 'server-endpoint'

export interface SectionWebOnlyEntry {
	section: string
	reason: string
}

export interface SectionGapEntry {
	section: string
	issue: string
	reason: string
}

export interface SectionInventory {
	web: string[]
	native: string[]
	webOnly?: SectionWebOnlyEntry[]
	openGaps?: SectionGapEntry[]
}

export interface NativeMapping {
	nativeViews: string[]
	sections: SectionInventory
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

function normalizeSectionName(name: string): string {
	return name.trim().toLowerCase()
}

function validateSectionInventory(
	route: string,
	sections: SectionInventory | undefined,
	errors: string[],
): void {
	if (!sections || !Array.isArray(sections.web) || !Array.isArray(sections.native)) {
		errors.push(
			`Mapping for "${route}" must include a "sections" inventory with "web" and "native" arrays.`,
		)
		return
	}
	if (sections.web.length === 0) {
		errors.push(`Mapping for "${route}" must list at least one web section in "sections.web".`)
	}
	if (sections.native.length === 0) {
		errors.push(
			`Mapping for "${route}" must list at least one native section in "sections.native".`,
		)
	}

	const webSet = new Set(sections.web.map(normalizeSectionName))
	const nativeSet = new Set(sections.native.map(normalizeSectionName))
	const webOnlySet = new Set<string>()
	const openGapSet = new Set<string>()

	for (const entry of sections.webOnly ?? []) {
		if (!entry.section || entry.section.trim().length === 0) {
			errors.push(`Route "${route}" has a sections.webOnly entry with an empty "section".`)
			continue
		}
		if (!entry.reason || entry.reason.trim().length === 0) {
			errors.push(
				`Route "${route}" sections.webOnly entry "${entry.section}" must include a non-empty "reason".`,
			)
		}
		const norm = normalizeSectionName(entry.section)
		if (!webSet.has(norm)) {
			errors.push(
				`Route "${route}" sections.webOnly entry "${entry.section}" is not listed in sections.web.`,
			)
		}
		if (nativeSet.has(norm)) {
			errors.push(
				`Route "${route}" sections.webOnly entry "${entry.section}" is already in sections.native.`,
			)
		}
		webOnlySet.add(norm)
	}

	for (const entry of sections.openGaps ?? []) {
		if (!entry.section || entry.section.trim().length === 0) {
			errors.push(`Route "${route}" has a sections.openGaps entry with an empty "section".`)
			continue
		}
		if (!entry.issue || !/^#\d+$/.test(entry.issue.trim())) {
			errors.push(
				`Route "${route}" sections.openGaps entry "${entry.section}" must reference a tracking issue (e.g. "#693").`,
			)
		}
		if (!entry.reason || entry.reason.trim().length === 0) {
			errors.push(
				`Route "${route}" sections.openGaps entry "${entry.section}" must include a non-empty "reason".`,
			)
		}
		const norm = normalizeSectionName(entry.section)
		if (!webSet.has(norm)) {
			errors.push(
				`Route "${route}" sections.openGaps entry "${entry.section}" is not listed in sections.web.`,
			)
		}
		if (nativeSet.has(norm)) {
			errors.push(
				`Route "${route}" sections.openGaps entry "${entry.section}" is already implemented in sections.native.`,
			)
		}
		openGapSet.add(norm)
	}

	for (const webSection of sections.web) {
		const norm = normalizeSectionName(webSection)
		if (!nativeSet.has(norm) && !webOnlySet.has(norm) && !openGapSet.has(norm)) {
			errors.push(
				`Route "${route}" web section "${webSection}" is missing from sections.native (native is a subset of web; implement it natively, or add it to sections.webOnly or sections.openGaps).`,
			)
		}
	}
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
		validateSectionInventory(route, mapping.sections, errors)
	}

	checkSettingsSpecParity(root, errors)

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

function checkSettingsSpecParity(root: string, errors: string[]): void {
	const catalogPath = path.resolve(
		root,
		'apps/apple/HareSettingsKit/Sources/HareSettingsUI/HareSettingsCatalog.swift',
	)
	if (!existsSync(catalogPath)) return

	const catalogSource = readFileSync(catalogPath, 'utf8')
	const typesMatch = catalogSource.match(/public static let types = \[([^\]]+)\]/)
	if (!typesMatch) {
		errors.push('Could not parse HareSettingsCatalog.types in HareSettingsCatalog.swift.')
		return
	}
	const nativeTypes = new Set(Array.from(typesMatch[1]!.matchAll(/"([^"]+)"/g), (m) => m[1]!))

	const spec = buildSettingsSpec({
		definition: defaultDefinition,
		canEdit: true,
		sent,
		catalog: fakeCatalog,
		orgTimezone: 'UTC',
		availableSubAgents: [{ id: 'sub-1', name: 'Helper' }],
	})

	for (const tab of SETTINGS_LAYOUT) {
		for (const section of tab.sections) {
			for (const field of section.fields) {
				const el = spec.elements[field.path]
				if (!el) {
					errors.push(`Settings spec missing element for LayoutField "${field.path}".`)
					continue
				}
				if (el.type === 'Unknown') {
					errors.push(`LayoutField "${field.path}" fell back to Unknown in buildSettingsSpec.`)
				} else if (!nativeTypes.has(el.type)) {
					errors.push(
						`LayoutField "${field.path}" emitted "${el.type}" which is not registered in HareSettingsCatalog.swift.`,
					)
				}
			}
		}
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
