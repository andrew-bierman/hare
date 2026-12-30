// Pure unified-diff detection and dual-column line-number parsing helpers.

export type DiffLineKind = 'file-header' | 'hunk' | 'add' | 'remove' | 'context' | 'meta'

export interface ParsedDiffLine {
	kind: DiffLineKind
	oldLine: number | null
	newLine: number | null
	prefix: string
	text: string
	raw: string
}

export interface DiffSummary {
	files: number
	additions: number
	deletions: number
	hunks: number
}

export interface ParsedDiff {
	lines: ParsedDiffLine[]
	summary: DiffSummary
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** Returns true when `content` matches unified diff conventions (git diff or standard ---/+++/@@ hunks). */
export function looksLikeUnifiedDiff(content: string): boolean {
	if (!content) return false
	const lines = content.split('\n')
	let hasGitHeader = false
	let hasOldHeader = false
	let hasNewHeader = false
	let hasHunk = false
	let hasChangeLine = false

	const limit = Math.min(lines.length, 400)
	for (let i = 0; i < limit; i += 1) {
		const line = lines[i] ?? ''
		if (line.startsWith('diff --git ')) hasGitHeader = true
		else if (line.startsWith('--- ')) hasOldHeader = true
		else if (line.startsWith('+++ ')) hasNewHeader = true
		else if (HUNK_HEADER_RE.test(line)) hasHunk = true
		else if (
			(line.startsWith('+') && !line.startsWith('+++')) ||
			(line.startsWith('-') && !line.startsWith('---'))
		) {
			hasChangeLine = true
		}

		if (hasHunk && (hasGitHeader || (hasOldHeader && hasNewHeader) || hasChangeLine)) {
			return true
		}
	}
	return hasGitHeader && hasOldHeader && hasNewHeader
}

/** Parses unified diff text into typed rows with dual old/new line numbers and change totals. */
export function parseUnifiedDiff(content: string): ParsedDiff {
	const rawLines = content.split('\n')
	const lines: ParsedDiffLine[] = []
	let oldLine: number | null = null
	let newLine: number | null = null
	let additions = 0
	let deletions = 0
	let hunks = 0
	let gitFiles = 0
	let plusHeaders = 0

	for (const raw of rawLines) {
		if (raw.startsWith('diff --git ')) {
			gitFiles += 1
			oldLine = null
			newLine = null
			lines.push({ kind: 'file-header', oldLine: null, newLine: null, prefix: '', text: raw, raw })
			continue
		}
		if (raw.startsWith('--- ') || raw.startsWith('+++ ')) {
			if (raw.startsWith('+++ ')) plusHeaders += 1
			lines.push({ kind: 'file-header', oldLine: null, newLine: null, prefix: '', text: raw, raw })
			continue
		}
		if (
			raw.startsWith('index ') ||
			raw.startsWith('new file mode ') ||
			raw.startsWith('deleted file mode ') ||
			raw.startsWith('rename from ') ||
			raw.startsWith('rename to ') ||
			raw.startsWith('\\ No newline')
		) {
			lines.push({ kind: 'meta', oldLine: null, newLine: null, prefix: '', text: raw, raw })
			continue
		}
		const hunkMatch = HUNK_HEADER_RE.exec(raw)
		if (hunkMatch) {
			hunks += 1
			oldLine = Number.parseInt(hunkMatch[1] ?? '1', 10)
			newLine = Number.parseInt(hunkMatch[2] ?? '1', 10)
			lines.push({ kind: 'hunk', oldLine: null, newLine: null, prefix: '@@', text: raw, raw })
			continue
		}
		if (oldLine !== null && newLine !== null) {
			if (raw.startsWith('+')) {
				additions += 1
				lines.push({
					kind: 'add',
					oldLine: null,
					newLine,
					prefix: '+',
					text: raw.slice(1),
					raw,
				})
				newLine += 1
				continue
			}
			if (raw.startsWith('-')) {
				deletions += 1
				lines.push({
					kind: 'remove',
					oldLine,
					newLine: null,
					prefix: '-',
					text: raw.slice(1),
					raw,
				})
				oldLine += 1
				continue
			}
			const isExplicitContext = raw.startsWith(' ')
			lines.push({
				kind: 'context',
				oldLine,
				newLine,
				prefix: isExplicitContext ? ' ' : '',
				text: isExplicitContext ? raw.slice(1) : raw,
				raw,
			})
			oldLine += 1
			newLine += 1
			continue
		}
		lines.push({ kind: 'context', oldLine: null, newLine: null, prefix: '', text: raw, raw })
	}

	return {
		lines,
		summary: {
			files: gitFiles > 0 ? gitFiles : plusHeaders > 0 ? plusHeaders : hunks > 0 ? 1 : 0,
			additions,
			deletions,
			hunks,
		},
	}
}
