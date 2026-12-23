import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { SAMPLING_SETTING_KEYS } from '../packages/definition/src/sampling'
import {
	formatCoverageRatio,
	formatSummaryTable,
	parseEscapeHatches,
	parseMarkdownTableRow,
	parseParityMatrix,
	summarizeParity,
	validateParityDoc,
} from './parity-summary'

const repoRoot = path.resolve(import.meta.dirname, '..')
const parityDocPath = path.join(repoRoot, 'docs/revamp/06-sdk-parity.md')

const SAMPLE_DOC = `# Sample parity

## Summary

| Status | Count |
|---|---:|
| \`exposed\` | 2 |
| \`partial\` | 1 |
| \`planned\` | 1 |
| \`proposed\` | 1 |
| \`platform\` | 2 |
| \`excluded\` | 1 |
| **Total** | **8** |
| **User-configurable coverage** (\`exposed / (exposed + partial + planned + proposed)\`) | **2 / 5 (40.0%)** |

## SDK option matrix

| SDK option | Definition field | Settings UI | Status |
|---|---|---|---|
| \`Think.maxSteps\` | \`loop.maxSteps\` | Chat tab | exposed |
| \`Think.getModel\` | \`model.id\` | Model tab | exposed |
| \`Think.waitForMcpConnections\` | \`mcp.connectTimeoutMs\` | — | partial: no UI |
| \`addMcpServer options.transport.type\` | \`mcp.servers[].transport\` | — | planned A11 (\`"auto" \\| "sse" \\| "streamable-http"\`) |
| \`TurnConfig.temperature\` | \`model.temperature\` (proposed) | — | proposed, no unit yet |
| \`Think.harness\` | — | — | platform (internal runtime handle) |
| \`Think.beforeStep\` | — | — | platform (step hook) |
| \`TurnConfig.system\` | — | — | excluded (deprecated) |

## Escape hatches

| SDK option | Status | Escape hatch | Notes |
|---|---|---|---|
| \`Think.waitForMcpConnections\` | \`partial\` | \`declarative\` | Set via API/MCP saveAgentVersion. |
| \`addMcpServer options.transport.type\` | \`planned\` | \`custom MCP or gateway\` | Proxy via Streamable HTTP MCP. |
| \`TurnConfig.temperature\` | \`proposed\` | \`user's own worker via hare-connect\` | Set in beforeTurn on BYO Worker. |
| \`Think.harness\` | \`platform\` | \`none yet\` | Internal handle. |
| \`Think.beforeStep\` | \`platform\` | \`sandboxed code\` | Extension hooks in C-code. |
| \`TurnConfig.system\` | \`excluded\` | \`none yet\` | Deprecated alias. |
`

function extractPublicThinkMembers(): string[] {
	const candidates = [
		path.join(repoRoot, 'apps/hare-agents/node_modules/@cloudflare/think'),
		path.join(repoRoot, 'node_modules/@cloudflare/think'),
	]
	const thinkDir = candidates.find((dir) => existsSync(path.join(dir, 'package.json')))
	if (!thinkDir) {
		throw new Error('Could not locate installed @cloudflare/think package')
	}
	const thinkEntryDts = readFileSync(path.join(thinkDir, 'dist/think.d.ts'), 'utf8')
	const mgrRel = /from\s+"(\.\/manager-[^"]+)\.js"/.exec(thinkEntryDts)?.[1]
	if (!mgrRel) {
		throw new Error(
			'Could not locate manager declaration bundle from @cloudflare/think/dist/think.d.ts',
		)
	}
	const mgrDts = readFileSync(path.join(thinkDir, 'dist', `${mgrRel}.d.ts`), 'utf8')
	const classMatch = /declare class Think\b[^{]*\{([\s\S]*?)\n\}/.exec(mgrDts)
	if (!classMatch?.[1]) {
		throw new Error('Could not find `declare class Think` in @cloudflare/think declarations')
	}

	let depth = 0
	const members = new Set<string>()
	for (const line of classMatch[1].split('\n')) {
		const trimmed = line.trim()
		if (
			depth === 0 &&
			trimmed.length > 0 &&
			!trimmed.startsWith('*') &&
			!trimmed.startsWith('//') &&
			!trimmed.startsWith('/*')
		) {
			const m =
				/^\s+(protected\s+|private\s+|#)?(?:static\s+)?(?:readonly\s+)?(?:async\s+)?(?:get\s+|set\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[?:(<;=]/.exec(
					line,
				)
			const modifier = m?.[1]
			const name = m?.[2]
			if (!modifier && name && name !== 'constructor' && !name.startsWith('_')) {
				members.add(name)
			}
		}
		for (const ch of line) {
			if (ch === '(' || ch === '{') depth++
			else if (ch === ')' || ch === '}') depth--
		}
	}
	return [...members].sort()
}

describe('parity-summary', () => {
	it('splits markdown table rows while preserving escaped pipes inside cells', () => {
		const cells = parseMarkdownTableRow(
			'| `opt` | `field` | — | planned A11 (`"auto" \\| "sse" \\| "streamable-http"`) |',
		)
		expect(cells).toEqual([
			'`opt`',
			'`field`',
			'—',
			'planned A11 (`"auto" | "sse" | "streamable-http"`)',
		])
	})

	it('parses matrix rows, counts statuses, and computes user-configurable coverage', () => {
		const rows = parseParityMatrix(SAMPLE_DOC)
		expect(rows).toHaveLength(8)
		const summary = summarizeParity(rows)
		expect(summary.counts).toEqual({
			exposed: 2,
			partial: 1,
			planned: 1,
			proposed: 1,
			platform: 2,
			excluded: 1,
		})
		expect(summary.total).toBe(8)
		expect(summary.userConfigurableTotal).toBe(5)
		expect(summary.userConfigurableCoverage).toBeCloseTo(0.4, 5)
		expect(formatCoverageRatio(summary)).toBe('2 / 5 (40.0%)')
		expect(validateParityDoc(SAMPLE_DOC)).toEqual([])
	})

	it('parses all five escape-hatch tiers', () => {
		const hatches = parseEscapeHatches(SAMPLE_DOC)
		expect(hatches.map((h) => h.tier)).toEqual([
			'declarative',
			'custom MCP or gateway',
			"user's own worker via hare-connect",
			'none yet',
			'sandboxed code',
			'none yet',
		])
	})

	it('rejects unknown status prefixes and duplicate SDK options', () => {
		const badStatus = SAMPLE_DOC.replace('exposed |', 'shipped |')
		expect(() => parseParityMatrix(badStatus)).toThrow(/must start with one of/)

		const dupOption = SAMPLE_DOC.replace('`Think.getModel`', '`Think.maxSteps`')
		expect(() => parseParityMatrix(dupOption)).toThrow(/duplicate SDK option/)
	})

	it('flags drift in the summary table and missing or invalid escape hatches', () => {
		const staleSummary = SAMPLE_DOC.replace('| `exposed` | 2 |', '| `exposed` | 3 |')
		const summaryErrors = validateParityDoc(staleSummary)
		expect(summaryErrors).toHaveLength(1)
		expect(summaryErrors[0]).toContain('`## Summary` table is out of sync')

		const missingHatch = SAMPLE_DOC.replace(
			'\n| `Think.beforeStep` | `platform` | `sandboxed code` | Extension hooks in C-code. |',
			'',
		)
		const missingErrors = validateParityDoc(missingHatch)
		expect(missingErrors).toEqual([
			'Non-exposed row `Think.beforeStep` (platform) is missing from `## Escape hatches`',
		])

		const exposedInHatches = `${SAMPLE_DOC.trimEnd()}\n| \`Think.maxSteps\` | \`partial\` | \`declarative\` | Wrong. |\n`
		expect(validateParityDoc(exposedInHatches)).toContain(
			'Exposed row `Think.maxSteps` must not appear in `## Escape hatches`',
		)
	})

	it('keeps docs/revamp/06-sdk-parity.md honest and aligned with installed @cloudflare/think', () => {
		const markdown = readFileSync(parityDocPath, 'utf8')
		expect(validateParityDoc(markdown)).toEqual([])

		const rows = parseParityMatrix(markdown)
		const summary = summarizeParity(rows)
		expect(formatSummaryTable(summary)).toContain('User-configurable coverage')

		const transport = rows.find((r) => r.option === '`addMcpServer options.transport.type`')
		expect(transport).toMatchObject({
			definitionField: '`mcp.servers[].transport`',
			status: 'exposed',
		})
		expect(parseEscapeHatches(markdown).map((h) => h.option)).not.toContain(
			'`addMcpServer options.transport.type`',
		)

		const documentedOptions = new Set(rows.map((r) => r.option))
		const publicThinkMembers = extractPublicThinkMembers()
		expect(publicThinkMembers.length).toBeGreaterThan(80)
		const missing = publicThinkMembers.filter((name) => !documentedOptions.has(`\`Think.${name}\``))
		expect(missing).toEqual([])
	})

	it('should list every sampling setting the definition carries as exposed', () => {
		const rows = parseParityMatrix(readFileSync(parityDocPath, 'utf8'))
		const statuses = Object.fromEntries(
			SAMPLING_SETTING_KEYS.map((key) => [
				key,
				rows.find((row) => row.option === `\`TurnConfig.${key}\``)?.status,
			]),
		)
		expect(statuses).toEqual({
			...Object.fromEntries(SAMPLING_SETTING_KEYS.map((key) => [key, 'exposed'])),
			// Save rejects it and the runtime drops it: chat completions take no topK.
			topK: 'excluded',
		})
	})

	it('should keep the sandbox row planned while Think ships only a stub', () => {
		const rows = parseParityMatrix(readFileSync(parityDocPath, 'utf8'))
		const row = rows.find((r) => r.option.includes('createSandboxTools'))
		expect(row).toMatchObject({ definitionField: '`tools.sandbox` (proposed)', status: 'planned' })
	})

	it('should keep voice keyterms exposed in both the web settings and the settings spec', () => {
		const rows = parseParityMatrix(readFileSync(parityDocPath, 'utf8'))
		const row = rows.find((r) => r.option.includes('WorkersAIFluxSTTOptions.keyterms'))
		expect(row).toMatchObject({
			definitionField: '`voice.keyterms`',
			settingsUi: 'Voice tab → Key terms',
			status: 'exposed',
		})
		expect(row?.statusText).not.toMatch(/not yet in/i)
		expect(row?.statusText).toContain('settings-spec.ts')
	})
})
