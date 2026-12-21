// check:conventions: repo-wide static convention checks, one function per rule.
// Each violation is a single line naming the file, line (when known), and preferred form.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '..')

/** Files currently allowed to call `createServerFn`. This list may only shrink. */
export const SERVER_FN_ALLOWLIST = new Set([
	'apps/hare-web/src/lib/admin.ts',
	'apps/hare-web/src/lib/auth-config.ts',
	'apps/hare-web/src/lib/connect.ts',
	'apps/hare-web/src/lib/landing.ts',
	'apps/hare-web/src/lib/usage.ts',
])

/** Files allowed to import `*.server.ts` at runtime (server-only modules and API routes). */
export const SERVER_IMPORT_ALLOWLIST = new Set([
	...SERVER_FN_ALLOWLIST,
	'apps/hare-web/src/routes/api/v1/$.ts',
])

/** Single catalog/fallback module allowed to contain hardcoded model ID string literals. */
export const MODEL_ID_ALLOWLIST = new Set(['packages/kit/src/catalog.ts'])

/** Files allowed to mention `/tmp` (e.g. a guard rejecting it, or the convention check itself). */
export const NO_TMP_ALLOWLIST = new Set([
	'scripts/db/check-drizzle-migrations.ts',
	'scripts/check-conventions.ts',
	'scripts/check-conventions.test.ts',
])

/** Files allowed to call raw `fetch('/api/...')`. */
export const RAW_API_FETCH_ALLOWLIST = new Set(['apps/hare-web/src/lib/app-version-client.ts'])

const MODEL_ID_LITERAL =
	/(['"`])(?:(?!\1)[^\\\n])*(?:@cf\/(?!\$\{)|claude-|gpt-|gemini-|deepseek|kimi|glm|qwen|llama)/
const RAW_API_FETCH = /\bfetch\s*\(\s*['"`]\/api\//
const TMP_LITERAL = /(['"`])\/tmp(?:\/|\1)|os\.tmpdir\s*\(/
const TODO_NO_ISSUE = /\b(?:TODO|FIXME|HACK)\b(?!\s*\([^)]*#\d+\)|\s*#\d+|\s+[^\n]*#\d+)/
const E2E_WAIT_TIMEOUT = /\bwaitForTimeout\s*\(/
const E2E_ONLY = /\b(?:test|describe)\s*\.\s*only\s*\(/

function walk(dir: string, keep: (rel: string) => boolean, root = repoRoot): string[] {
	if (!existsSync(dir)) return []
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry)
		if (statSync(full).isDirectory()) {
			if (entry === 'node_modules' || entry === 'dist' || entry === '.git') return []
			return walk(full, keep, root)
		}
		const rel = path.relative(root, full).split(path.sep).join('/')
		return keep(rel) ? [rel] : []
	})
}

function isGenerated(rel: string): boolean {
	return (
		rel.endsWith('.gen.ts') ||
		rel.includes('/components/ui/') ||
		rel.includes('/components/ai-elements/')
	)
}

function stripComments(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
		.replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

function findLines(source: string, pattern: RegExp): number[] {
	const lines = source.split('\n')
	const hits: number[] = []
	for (let i = 0; i < lines.length; i++) {
		if (pattern.test(lines[i] ?? '')) hits.push(i + 1)
	}
	return hits
}

function extractImports(
	source: string,
): Array<{ line: number; specifier: string; isType: boolean }> {
	const out: Array<{ line: number; specifier: string; isType: boolean }> = []
	const re = /^\s*(import|export)\s+(type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm
	for (const m of source.matchAll(re)) {
		const idx = m.index ?? 0
		const line = source.slice(0, idx).split('\n').length
		out.push({ line, specifier: m[3] ?? '', isType: Boolean(m[2]) })
	}
	return out
}

/** Rule 1: no `createServerFn` or runtime `*.server` imports outside explicit allowlists. */
export function checkServerFnAndImports(
	files: Array<{ rel: string; source: string }>,
	serverFnAllowlist = SERVER_FN_ALLOWLIST,
	serverImportAllowlist = SERVER_IMPORT_ALLOWLIST,
): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		if (!rel.startsWith('apps/hare-web/src/')) continue
		const code = stripComments(source)
		if (!serverFnAllowlist.has(rel)) {
			for (const line of findLines(code, /\bcreateServerFn\b/)) {
				violations.push(
					`${rel}:${line} uses createServerFn outside the allowlist; add an operation in @hare/core instead.`,
				)
			}
		}
		if (!rel.endsWith('.server.ts') && !serverImportAllowlist.has(rel)) {
			for (const imp of extractImports(code)) {
				if (!imp.isType && imp.specifier.endsWith('.server')) {
					violations.push(
						`${rel}:${imp.line} imports server module '${imp.specifier}' at runtime; use @hare/core or import type instead.`,
					)
				}
			}
		}
	}
	return violations
}

/** Rule 3: no hardcoded model ID string literals outside the catalog fallback module. */
export function checkHardcodedModelIds(
	files: Array<{ rel: string; source: string }>,
	allowlist = MODEL_ID_ALLOWLIST,
): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		if (allowlist.has(rel)) continue
		if (
			!rel.startsWith('apps/hare-web/src/') &&
			!rel.startsWith('packages/kit/src/') &&
			!rel.startsWith('packages/templates/src/') &&
			!rel.startsWith('apps/hare-agents/src/')
		) {
			continue
		}
		const code = stripComments(source)
		for (const line of findLines(code, MODEL_ID_LITERAL)) {
			violations.push(
				`${rel}:${line} hardcodes a model id literal; read from the live catalog or import a default from @hare/kit.`,
			)
		}
	}
	return violations
}

/** Rule 4: FSD / package / cross-app import boundaries. */
export function checkImportBoundaries(files: Array<{ rel: string; source: string }>): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		const code = stripComments(source)
		const imports = extractImports(code)
		if (rel.startsWith('apps/hare-web/src/lib/')) {
			for (const imp of imports) {
				if (/^(?:@\/|\.\.\/)(?:components|routes)(?:\/|$)/.test(imp.specifier)) {
					violations.push(
						`${rel}:${imp.line} lib must not import '${imp.specifier}'; keep components/routes above lib.`,
					)
				}
			}
		}
		if (rel.startsWith('apps/hare-web/src/components/ui/')) {
			for (const imp of imports) {
				if (
					(imp.specifier.startsWith('@/') || imp.specifier.startsWith('.')) &&
					!/^(?:@\/components\/ui(?:\/|$)|@\/lib\/utils$|@\/hooks(?:\/|$)|\.\/)/.test(imp.specifier)
				) {
					violations.push(
						`${rel}:${imp.line} components/ui must not import '${imp.specifier}'; only ui, lib/utils, and hooks are allowed.`,
					)
				}
			}
		}
		// Code that runs in the browser must use '@hare/kit/browser': the full '@hare/kit' reaches
		// 'agents/chat', which constructs AsyncLocalStorage on import and crashes the page.
		if (
			/^packages\/(?:templates|definition)\/src\//.test(rel) ||
			rel.startsWith('apps/hare-web/src/components/')
		) {
			for (const imp of imports) {
				if (imp.specifier === '@hare/kit' && !imp.isType && !/\.test\.tsx?$/.test(rel)) {
					violations.push(
						`${rel}:${imp.line} browser-reachable code must import '@hare/kit/browser', not '@hare/kit' (it loads agents/chat).`,
					)
				}
			}
		}
		if (rel.startsWith('packages/')) {
			for (const imp of imports) {
				if (/(?:^|\/)apps\//.test(imp.specifier)) {
					violations.push(
						`${rel}:${imp.line} packages/* must not import from apps/* ('${imp.specifier}').`,
					)
				}
			}
		}
		const appMatch = rel.match(/^apps\/([^/]+)\//)
		if (appMatch) {
			const ownApp = appMatch[1]
			for (const imp of imports) {
				const otherApp = imp.specifier.match(/(?:^|\/)apps\/([^/]+)(?:\/|$)/)?.[1]
				if (otherApp && otherApp !== ownApp) {
					violations.push(
						`${rel}:${imp.line} app '${ownApp}' must not import from app '${otherApp}' ('${imp.specifier}').`,
					)
				}
			}
		}
	}
	return violations
}

/** Rule 5: no raw `fetch('/api/...')` in apps/hare-web/src outside api-client and version check. */
export function checkRawApiFetch(
	files: Array<{ rel: string; source: string }>,
	allowlist = RAW_API_FETCH_ALLOWLIST,
): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		if (!rel.startsWith('apps/hare-web/src/')) continue
		if (allowlist.has(rel) || /\/lib\/api-client[^/]*\.ts$/.test(rel)) continue
		const code = stripComments(source)
		for (const line of findLines(code, RAW_API_FETCH)) {
			violations.push(
				`${rel}:${line} calls raw fetch('/api/...'); use the typed Eden client from @/lib/api-client.`,
			)
		}
	}
	return violations
}

/** Lines where `test.skip(...)`/`describe.skip(...)` carries no non-empty string reason anywhere in its arguments. */
function findSkipsWithoutReason(code: string): number[] {
	const lines: number[] = []
	for (const m of code.matchAll(/\b(?:test|describe)\s*\.\s*skip\s*\(/g)) {
		const start = m.index ?? 0
		const open = start + m[0].length
		// Only the arguments of this call: stop at its matching closing parenthesis.
		let depth = 1
		let end = open
		while (end < code.length && depth > 0) {
			const ch = code[end]
			if (ch === '(') depth++
			else if (ch === ')') depth--
			end++
		}
		if (!/(['"`])[^'"`\n]+\1/.test(code.slice(open, end))) {
			lines.push(code.slice(0, start).split('\n').length)
		}
	}
	return lines
}

/** Rule 6: E2E hygiene (no waitForTimeout, no .only, no .skip without a reason). */
export function checkE2eHygiene(files: Array<{ rel: string; source: string }>): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		if (!rel.startsWith('apps/hare-web/e2e/')) continue
		const code = stripComments(source)
		for (const line of findLines(code, E2E_WAIT_TIMEOUT)) {
			violations.push(
				`${rel}:${line} uses waitForTimeout; wait for an observable condition or animation frame instead.`,
			)
		}
		for (const line of findLines(code, E2E_ONLY)) {
			violations.push(`${rel}:${line} leaves .only in E2E tests; remove it before committing.`)
		}
		for (const line of findSkipsWithoutReason(code)) {
			violations.push(
				`${rel}:${line} uses .skip without a reason string; pass a reason or delete the test.`,
			)
		}
	}
	return violations
}

/** Rule 7: no `/tmp` or `os.tmpdir()` in scripts/ and apps/ source. */
export function checkNoTmp(
	files: Array<{ rel: string; source: string }>,
	allowlist = NO_TMP_ALLOWLIST,
): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		if (allowlist.has(rel)) continue
		if (!rel.startsWith('scripts/') && !rel.startsWith('apps/')) continue
		const code = stripComments(source)
		for (const line of findLines(code, TMP_LITERAL)) {
			violations.push(
				`${rel}:${line} references /tmp or os.tmpdir(); use ~/.cache/hare-revamp/tmp or TMPDIR instead.`,
			)
		}
	}
	return violations
}

/** Rule 8: no TODO/FIXME/HACK without an issue reference (#123). */
export function checkTodoIssueRefs(files: Array<{ rel: string; source: string }>): string[] {
	const violations: string[] = []
	for (const { rel, source } of files) {
		const lines = source.split('\n')
		for (let i = 0; i < lines.length; i++) {
			const line = lines[i] ?? ''
			if (
				TODO_NO_ISSUE.test(line) &&
				!rel.endsWith('check-conventions.ts') &&
				!rel.endsWith('check-conventions.test.ts')
			) {
				violations.push(
					`${rel}:${i + 1} has TODO/FIXME/HACK without an issue reference; add (#123) or resolve it.`,
				)
			}
		}
	}
	return violations
}

/** Rule 9: advisory warning for non-generated source files above 500 lines (non-blocking). */
export function findOversizedFiles(
	files: Array<{ rel: string; source: string }>,
	limit = 500,
): Array<{ rel: string; lines: number }> {
	const out: Array<{ rel: string; lines: number }> = []
	for (const { rel, source } of files) {
		if (
			isGenerated(rel) ||
			rel.includes('/test/') ||
			rel.includes('/e2e/') ||
			rel.startsWith('scripts/')
		) {
			continue
		}
		const lines = source.split('\n').length
		if (lines > limit) out.push({ rel, lines })
	}
	return out.sort((a, b) => b.lines - a.lines)
}

export function runConventionsCheck(root = repoRoot): {
	violations: string[]
	warnings: Array<{ rel: string; lines: number }>
} {
	const dirs = [
		'apps/hare-web/src',
		'apps/hare-web/test',
		'apps/hare-web/e2e',
		'apps/hare-agents/src',
		'apps/hare-agents/test',
		'packages',
		'scripts',
	]
	const paths = dirs.flatMap((dir) =>
		walk(path.join(root, dir), (rel) => /\.tsx?$/.test(rel) && !isGenerated(rel), root),
	)
	const files = paths.map((rel) => ({ rel, source: readFileSync(path.join(root, rel), 'utf8') }))
	const violations = [
		...checkServerFnAndImports(files),
		...checkHardcodedModelIds(files),
		...checkImportBoundaries(files),
		...checkRawApiFetch(files),
		...checkE2eHygiene(files),
		...checkNoTmp(files),
		...checkTodoIssueRefs(files),
	]
	const warnings = findOversizedFiles(files)
	return { violations, warnings }
}

if (import.meta.main) {
	const { violations, warnings } = runConventionsCheck()
	if (warnings.length > 0) {
		console.warn(
			`check:conventions warning (${warnings.length} file(s) > 500 lines):\n` +
				warnings.map((w) => `  ${w.lines}\t${w.rel}`).join('\n'),
		)
	}
	if (violations.length > 0) {
		console.error(`check:conventions failed (${violations.length} violation(s)):`)
		for (const v of violations) console.error(`- ${v}`)
		process.exit(1)
	}
	console.log('check:conventions passed (0 violations).')
}
