#!/usr/bin/env bun
/**
 * Anti-regression hygiene check for `apps/apple/Hare` SwiftUI views.
 *
 * Fails on any NEW:
 *   1. `colorLiteral`: `Color(red:` hardcoded RGB literals (use `HareColors` instead).
 *   2. `fixedTextWidth`: `.frame(width:` on text containers (`Text`, `TextField`, `TextEditor`, `Label`, `Button`).
 *   3. `forceUnwrapLayout`: force-unwrapped layout constants (`CGFloat(...)!`, `LayoutMetrics.*!`, etc.).
 *
 * Uses a shrink-only baseline (`docs/apple-ui-hygiene-baseline.json`) for pre-polish files so
 * subsequent screen PRs ratchet violations down to zero.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = path.resolve(import.meta.dirname, '..')
const DEFAULT_APPLE_DIR = 'apps/apple/Hare'
const DEFAULT_BASELINE_PATH = 'docs/apple-ui-hygiene-baseline.json'

export type HygieneRule =
	| 'colorLiteral'
	| 'fixedTextWidth'
	| 'forceUnwrapLayout'
	| 'fixedTaskSleep'
	| 'redundantCheckmarkButton'

export type FileViolationCounts = Partial<Record<HygieneRule, number>>

export interface HygieneBaseline {
	files: Record<string, FileViolationCounts>
}

export interface HygieneCheckResult {
	ok: boolean
	filesChecked: number
	counts: Record<string, FileViolationCounts>
	errors: string[]
}

const TEXT_CONTAINER_RE = /\b(?:Text|TextField|TextEditor|Label|Button)\s*\(/
const FIXED_WIDTH_RE = /\.frame\(\s*width\s*:/
const COLOR_RED_RE = /\bColor\(\s*red\s*:/
const FORCE_UNWRAP_LAYOUT_RE =
	/\b(?:CGFloat|Double|Int|CGSize|CGPoint|CGRect)\([^)]*\)!|\b(?:[A-Z][A-Za-z0-9]*(?:LayoutMetrics|Metrics|Spacing|Radius))\.[A-Za-z0-9_.]+!/
const FIXED_TASK_SLEEP_RE = /\bTask\.sleep\s*\(/
const REDUNDANT_CHECKMARK_BUTTON_RE =
	/\bButton\(\s*"(?:Save|Create|Join|Done)"\s*,\s*systemImage:\s*"checkmark"/

export function listSwiftFiles(dir: string, prefix = ''): string[] {
	if (!existsSync(dir)) return []
	const out: string[] = []
	for (const entry of readdirSync(dir).sort()) {
		const full = path.join(dir, entry)
		const rel = prefix ? `${prefix}/${entry}` : entry
		if (statSync(full).isDirectory()) {
			out.push(...listSwiftFiles(full, rel))
		} else if (entry.endsWith('.swift')) {
			out.push(rel)
		}
	}
	return out
}

export function scanSwiftSource(source: string): FileViolationCounts {
	const lines = source.split('\n')
	let colorLiteral = 0
	let fixedTextWidth = 0
	let forceUnwrapLayout = 0
	let fixedTaskSleep = 0
	let redundantCheckmarkButton = 0

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i] ?? ''
		const trimmed = line.trim()
		if (trimmed.startsWith('//')) continue

		if (COLOR_RED_RE.test(line)) {
			colorLiteral++
		}
		if (FORCE_UNWRAP_LAYOUT_RE.test(line)) {
			forceUnwrapLayout++
		}
		if (FIXED_TASK_SLEEP_RE.test(line)) {
			fixedTaskSleep++
		}
		if (REDUNDANT_CHECKMARK_BUTTON_RE.test(line)) {
			redundantCheckmarkButton++
		}
		if (FIXED_WIDTH_RE.test(line)) {
			const windowStart = Math.max(0, i - 3)
			const context = lines.slice(windowStart, i + 1).join('\n')
			if (TEXT_CONTAINER_RE.test(context)) {
				fixedTextWidth++
			}
		}
	}

	const counts: FileViolationCounts = {}
	if (colorLiteral > 0) counts.colorLiteral = colorLiteral
	if (fixedTextWidth > 0) counts.fixedTextWidth = fixedTextWidth
	if (forceUnwrapLayout > 0) counts.forceUnwrapLayout = forceUnwrapLayout
	if (fixedTaskSleep > 0) counts.fixedTaskSleep = fixedTaskSleep
	if (redundantCheckmarkButton > 0) counts.redundantCheckmarkButton = redundantCheckmarkButton
	return counts
}

export function checkAppleUiHygiene(options?: {
	root?: string
	appleDir?: string
	baselinePath?: string
}): HygieneCheckResult {
	const root = options?.root ?? ROOT
	const appleDir = path.resolve(root, options?.appleDir ?? DEFAULT_APPLE_DIR)
	const baselinePath = path.resolve(root, options?.baselinePath ?? DEFAULT_BASELINE_PATH)
	const errors: string[] = []

	if (!existsSync(appleDir)) {
		return {
			ok: false,
			filesChecked: 0,
			counts: {},
			errors: [`Apple views directory not found: ${appleDir}`],
		}
	}

	let baseline: HygieneBaseline = { files: {} }
	if (existsSync(baselinePath)) {
		try {
			baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as HygieneBaseline
		} catch (error) {
			return {
				ok: false,
				filesChecked: 0,
				counts: {},
				errors: [
					`Failed to parse hygiene baseline (${baselinePath}): ${error instanceof Error ? error.message : String(error)}`,
				],
			}
		}
	}

	const files = listSwiftFiles(appleDir)
	const counts: Record<string, FileViolationCounts> = {}
	const rules: HygieneRule[] = [
		'colorLiteral',
		'fixedTextWidth',
		'forceUnwrapLayout',
		'fixedTaskSleep',
		'redundantCheckmarkButton',
	]

	for (const rel of files) {
		const source = readFileSync(path.join(appleDir, rel), 'utf8')
		const fileCounts = scanSwiftSource(source)
		if (Object.keys(fileCounts).length > 0) {
			counts[rel] = fileCounts
		}
		const allowed = baseline.files[rel] ?? {}
		for (const rule of rules) {
			const actual = fileCounts[rule] ?? 0
			const maxAllowed = allowed[rule] ?? 0
			if (actual > maxAllowed) {
				errors.push(
					`${rel}: ${rule} increased (${actual} > baseline ${maxAllowed}). Use HareUI tokens/components instead.`,
				)
			}
		}
	}

	return {
		ok: errors.length === 0,
		filesChecked: files.length,
		counts,
		errors,
	}
}

if (import.meta.main) {
	const writeBaseline = process.argv.includes('--write-baseline')
	const result = checkAppleUiHygiene()
	if (writeBaseline) {
		const baselinePath = path.resolve(ROOT, DEFAULT_BASELINE_PATH)
		writeFileSync(baselinePath, `${JSON.stringify({ files: result.counts }, null, '\t')}\n`)
		console.log(`Wrote hygiene baseline for ${Object.keys(result.counts).length} file(s).`)
		process.exit(0)
	}
	if (!result.ok) {
		for (const err of result.errors) {
			console.error(`FAIL: ${err}`)
		}
		process.exit(1)
	}
	console.log(`OK: ${result.filesChecked} Swift files passed Apple UI hygiene check.`)
}
