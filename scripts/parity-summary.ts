#!/usr/bin/env bun
/**
 * Parses `docs/revamp/06-sdk-parity.md`, prints status counts and user-configurable coverage,
 * and verifies that the embedded summary table and escape-hatches table match the SDK option matrix.
 *
 * Usage:
 *   bun scripts/parity-summary.ts
 *   bun scripts/parity-summary.ts --check
 *   bun scripts/parity-summary.ts --json
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

export const PARITY_STATUSES = [
	'exposed',
	'partial',
	'planned',
	'proposed',
	'platform',
	'excluded',
] as const

export type ParityStatus = (typeof PARITY_STATUSES)[number]

export const ESCAPE_HATCH_TIERS = [
	'declarative',
	'custom MCP or gateway',
	'sandboxed code',
	"user's own worker via hare-connect",
	'none yet',
] as const

export type EscapeHatchTier = (typeof ESCAPE_HATCH_TIERS)[number]

export interface ParityRow {
	line: number
	option: string
	definitionField: string
	settingsUi: string
	status: ParityStatus
	statusText: string
}

export interface EscapeHatchRow {
	line: number
	option: string
	status: Exclude<ParityStatus, 'exposed'>
	tier: EscapeHatchTier
	notes: string
}

export interface ParitySummary {
	counts: Record<ParityStatus, number>
	total: number
	userConfigurableTotal: number
	userConfigurableCoverage: number
}

const DEFAULT_PARITY_DOC = path.resolve(import.meta.dirname, '../docs/revamp/06-sdk-parity.md')
const STATUS_SET = new Set<string>(PARITY_STATUSES)
const TIER_SET = new Set<string>(ESCAPE_HATCH_TIERS)

/** Splits a markdown table row on unescaped `|` delimiters and unescapes `\|` inside cells. */
export function parseMarkdownTableRow(line: string): string[] {
	const trimmed = line.trim()
	if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
		throw new Error(`Not a markdown table row: ${line}`)
	}
	return trimmed
		.split(/(?<!\\)\|/)
		.slice(1, -1)
		.map((cell) => cell.trim().replaceAll('\\|', '|'))
}

function isSeparatorRow(cells: readonly string[]): boolean {
	return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell))
}

function stripBackticks(value: string): string {
	const trimmed = value.trim()
	return trimmed.startsWith('`') && trimmed.endsWith('`') && trimmed.length >= 2
		? trimmed.slice(1, -1)
		: trimmed
}

function extractSectionTableRows(options: {
	markdown: string
	heading: string
}): Array<{ line: number; cells: string[] }> {
	const lines = options.markdown.split('\n')
	const startIdx = lines.findIndex((line) => line.trim() === options.heading)
	if (startIdx === -1) {
		throw new Error(`Missing section heading: ${options.heading}`)
	}
	const rows: Array<{ line: number; cells: string[] }> = []
	let seenHeader = false
	for (let i = startIdx + 1; i < lines.length; i++) {
		const raw = lines[i] ?? ''
		const trimmed = raw.trim()
		if (trimmed.startsWith('## ')) break
		if (!trimmed.startsWith('|')) continue
		const cells = parseMarkdownTableRow(trimmed)
		if (!seenHeader) {
			seenHeader = true
			continue
		}
		if (isSeparatorRow(cells)) continue
		rows.push({ line: i + 1, cells })
	}
	if (!seenHeader) {
		throw new Error(`Section "${options.heading}" does not contain a markdown table`)
	}
	return rows
}

function parseStatusPrefix(options: { statusText: string; line: number }): ParityStatus {
	const match = /^([a-z]+)\b/.exec(options.statusText)
	const token = match?.[1] ?? ''
	if (!STATUS_SET.has(token)) {
		throw new Error(
			`Line ${options.line}: status "${options.statusText}" must start with one of ${PARITY_STATUSES.join(', ')}`,
		)
	}
	return token as ParityStatus
}

/** Parses `## SDK option matrix` rows from `06-sdk-parity.md`. */
export function parseParityMatrix(markdown: string): ParityRow[] {
	const rawRows = extractSectionTableRows({ markdown, heading: '## SDK option matrix' })
	const seen = new Set<string>()
	return rawRows.map(({ line, cells }) => {
		if (cells.length !== 4) {
			throw new Error(`Line ${line}: expected 4 columns in SDK option matrix, got ${cells.length}`)
		}
		const [option = '', definitionField = '', settingsUi = '', statusText = ''] = cells
		if (!option) throw new Error(`Line ${line}: empty SDK option cell`)
		if (seen.has(option)) {
			throw new Error(`Line ${line}: duplicate SDK option ${option}`)
		}
		seen.add(option)
		const status = parseStatusPrefix({ statusText, line })
		return { line, option, definitionField, settingsUi, status, statusText }
	})
}

/** Parses `## Escape hatches` rows from `06-sdk-parity.md`. */
export function parseEscapeHatches(markdown: string): EscapeHatchRow[] {
	const rawRows = extractSectionTableRows({ markdown, heading: '## Escape hatches' })
	const seen = new Set<string>()
	return rawRows.map(({ line, cells }) => {
		if (cells.length !== 4) {
			throw new Error(`Line ${line}: expected 4 columns in Escape hatches, got ${cells.length}`)
		}
		const [option = '', rawStatus = '', rawTier = '', notes = ''] = cells
		if (!option) throw new Error(`Line ${line}: empty SDK option cell in Escape hatches`)
		if (seen.has(option)) {
			throw new Error(`Line ${line}: duplicate Escape hatches entry for ${option}`)
		}
		seen.add(option)
		const statusToken = stripBackticks(rawStatus)
		if (!STATUS_SET.has(statusToken) || statusToken === 'exposed') {
			throw new Error(
				`Line ${line}: Escape hatches status "${rawStatus}" must be a non-exposed status`,
			)
		}
		const tierToken = stripBackticks(rawTier)
		if (!TIER_SET.has(tierToken)) {
			throw new Error(
				`Line ${line}: Escape hatches tier "${rawTier}" must be one of: ${ESCAPE_HATCH_TIERS.join(', ')}`,
			)
		}
		return {
			line,
			option,
			status: statusToken as Exclude<ParityStatus, 'exposed'>,
			tier: tierToken as EscapeHatchTier,
			notes,
		}
	})
}

/** Aggregates counts by status and computes user-configurable coverage. */
export function summarizeParity(rows: readonly ParityRow[]): ParitySummary {
	const counts: Record<ParityStatus, number> = {
		exposed: 0,
		partial: 0,
		planned: 0,
		proposed: 0,
		platform: 0,
		excluded: 0,
	}
	for (const row of rows) {
		counts[row.status]++
	}
	const total = rows.length
	const userConfigurableTotal = counts.exposed + counts.partial + counts.planned + counts.proposed
	const userConfigurableCoverage =
		userConfigurableTotal === 0 ? 0 : counts.exposed / userConfigurableTotal
	return {
		counts,
		total,
		userConfigurableTotal,
		userConfigurableCoverage,
	}
}

export function formatCoverageRatio(summary: ParitySummary): string {
	const pct = (summary.userConfigurableCoverage * 100).toFixed(1)
	return `${summary.counts.exposed} / ${summary.userConfigurableTotal} (${pct}%)`
}

/** Formats the markdown table expected under `## Summary` at the top of `06-sdk-parity.md`. */
export function formatSummaryTable(summary: ParitySummary): string {
	const lines = [
		'| Status | Count |',
		'|---|---:|',
		...PARITY_STATUSES.map((status) => `| \`${status}\` | ${summary.counts[status]} |`),
		`| **Total** | **${summary.total}** |`,
		`| **User-configurable coverage** (\`exposed / (exposed + partial + planned + proposed)\`) | **${formatCoverageRatio(summary)}** |`,
	]
	return lines.join('\n')
}

function extractSummaryTableText(markdown: string): string | null {
	const lines = markdown.split('\n')
	const startIdx = lines.findIndex((line) => line.trim() === '## Summary')
	if (startIdx === -1) return null
	const tableLines: string[] = []
	for (let i = startIdx + 1; i < lines.length; i++) {
		const trimmed = (lines[i] ?? '').trim()
		if (trimmed.startsWith('## ')) break
		if (trimmed.startsWith('|')) tableLines.push(trimmed)
	}
	return tableLines.length > 0 ? tableLines.join('\n') : null
}

/**
 * Validates that `## Summary`, `## SDK option matrix`, and `## Escape hatches` agree with each other.
 * Returns an empty array when valid.
 */
export function validateParityDoc(markdown: string): string[] {
	const errors: string[] = []
	let matrixRows: ParityRow[] = []
	try {
		matrixRows = parseParityMatrix(markdown)
	} catch (error) {
		return [error instanceof Error ? error.message : String(error)]
	}

	const summary = summarizeParity(matrixRows)
	const expectedSummary = formatSummaryTable(summary)
	const actualSummary = extractSummaryTableText(markdown)
	if (!actualSummary) {
		errors.push('Missing `## Summary` table at top of parity document')
	} else if (actualSummary !== expectedSummary) {
		errors.push(
			`\`## Summary\` table is out of sync with \`## SDK option matrix\`.\nExpected:\n${expectedSummary}\nActual:\n${actualSummary}`,
		)
	}

	let hatchRows: EscapeHatchRow[] = []
	try {
		hatchRows = parseEscapeHatches(markdown)
	} catch (error) {
		errors.push(error instanceof Error ? error.message : String(error))
		return errors
	}

	const matrixByOption = new Map(matrixRows.map((row) => [row.option, row]))
	const hatchByOption = new Map(hatchRows.map((row) => [row.option, row]))

	for (const row of matrixRows) {
		if (row.status === 'exposed') {
			if (hatchByOption.has(row.option)) {
				errors.push(`Exposed row ${row.option} must not appear in \`## Escape hatches\``)
			}
			continue
		}
		const hatch = hatchByOption.get(row.option)
		if (!hatch) {
			errors.push(
				`Non-exposed row ${row.option} (${row.status}) is missing from \`## Escape hatches\``,
			)
		} else if (hatch.status !== row.status) {
			errors.push(
				`Escape hatches status mismatch for ${row.option}: matrix has "${row.status}", Escape hatches has "${hatch.status}"`,
			)
		}
	}

	for (const hatch of hatchRows) {
		if (!matrixByOption.has(hatch.option)) {
			errors.push(`Escape hatches entry ${hatch.option} does not exist in \`## SDK option matrix\``)
		}
	}

	return errors
}

if (import.meta.main) {
	const args = process.argv.slice(2)
	const checkOnly = args.includes('--check')
	const asJson = args.includes('--json')
	const fileArg = args.find((arg) => !arg.startsWith('--'))
	const docPath = fileArg ? path.resolve(fileArg) : DEFAULT_PARITY_DOC

	const markdown = readFileSync(docPath, 'utf8')
	const rows = parseParityMatrix(markdown)
	const summary = summarizeParity(rows)

	if (asJson) {
		console.log(
			JSON.stringify(
				{
					...summary,
					userConfigurableCoverageFormatted: formatCoverageRatio(summary),
				},
				null,
				2,
			),
		)
	} else if (!checkOnly) {
		console.log(formatSummaryTable(summary))
	}

	const errors = validateParityDoc(markdown)
	if (errors.length > 0) {
		console.error(`\nparity-summary failed (${errors.length} issue(s)):`)
		for (const err of errors) {
			console.error(`- ${err}`)
		}
		process.exit(1)
	}
	if (checkOnly) {
		console.log(
			`parity-summary passed (${summary.total} rows, user-configurable coverage ${formatCoverageRatio(summary)}).`,
		)
	}
}
