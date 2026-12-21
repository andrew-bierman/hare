// db:sql-ratchet: new hare code reaches D1 through typed Drizzle queries, and only the migration scripts run
// remote Wrangler D1 commands. Adapted from openmemory scripts/check-d1-sql-ratchet.ts.
// Ceilings in d1-raw-sql-ratchet.json may only go down: a file that drops below its ceiling must tighten it.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '../..')

/** The revamp's code. The old app (apps/web, packages/db, …) is deleted in D4 and not scanned. */
export const SCANNED_DIRS = [
	'apps/hare-web/src',
	'apps/hare-agents/src',
	'packages/data/src',
	'packages/definition/src',
	'packages/kit/src',
]

/** Files allowed to run `wrangler d1 … --remote` mutations. */
export const REMOTE_WRANGLER_D1_ALLOWLIST = new Set([
	'scripts/db/apply-d1-migrations-remote.sh',
	// Old app, deleted in D4. It must not be run against hare-db after the reset (R1).
	'apps/web/package.json',
])

const REMOTE_WRANGLER_D1 =
	/wrangler(?:\s+\S+)*\s+d1\s+(?:--remote\s+(?:migrations\s+apply|execute)|(?:migrations\s+apply|execute)[^\n]*--remote)/g
const RAW_SQL = [
	/(?:\?\.|\.)\s*prepare\s*\(/g, // D1 prepare
	/\bDB(?:\?\.|\.)\s*(?:exec|batch|raw)\s*\(/g, // direct D1 binding calls
	/(?:\?\.|\.)\s*(?:run|all|get|values)\s*\(\s*sql\b/g, // drizzle sql`` escape hatch
]

/** Blanks comments and string/template literals so patterns only see code. */
export function stripCommentsAndLiterals(source: string): string {
	return source
		.replace(/\/\*[\s\S]*?\*\//g, ' ')
		.replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
		.replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g, '""')
}

export function countRawD1SqlSites(source: string): number {
	const code = stripCommentsAndLiterals(source)
	return RAW_SQL.reduce((n, re) => n + (code.match(re)?.length ?? 0), 0)
}

function walk(dir: string, keep: (rel: string) => boolean): string[] {
	if (!existsSync(dir)) return []
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry)
		if (statSync(full).isDirectory()) return entry === 'node_modules' ? [] : walk(full, keep)
		const rel = path.relative(repoRoot, full).split(path.sep).join('/')
		return keep(rel) ? [rel] : []
	})
}

export function checkRemoteWranglerD1(
	root = repoRoot,
	allowlist = REMOTE_WRANGLER_D1_ALLOWLIST,
): string[] {
	const files = [
		'package.json',
		...readdirSync(path.join(root, 'apps')).map((a) => `apps/${a}/package.json`),
		...readdirSync(path.join(root, 'packages')).map((p) => `packages/${p}/package.json`),
		...walk(path.join(root, 'scripts'), () => true),
		...walk(path.join(root, '.github', 'workflows'), () => true),
	].filter((rel) => existsSync(path.join(root, rel)) && !allowlist.has(rel))
	return files.flatMap((rel) => {
		const text = readFileSync(path.join(root, rel), 'utf8').replace(/\\\r?\n/g, ' ')
		const hit = text.match(REMOTE_WRANGLER_D1)?.[0]
		return hit
			? [
					`${rel} runs a remote Wrangler D1 command (${hit}). Use scripts/db/apply-d1-migrations-remote.sh.`,
				]
			: []
	})
}

export function checkD1SqlRatchet(): { total: number; violations: string[] } {
	const configPath = path.join(import.meta.dirname, 'd1-raw-sql-ratchet.json')
	const ceilings = (
		JSON.parse(readFileSync(configPath, 'utf8')) as { files: Record<string, number> }
	).files
	const files = SCANNED_DIRS.flatMap((dir) =>
		walk(path.join(repoRoot, dir), (rel) => /\.tsx?$/.test(rel) && !rel.endsWith('.gen.ts')),
	)
	const violations: string[] = []
	let total = 0
	for (const rel of files) {
		const count = countRawD1SqlSites(readFileSync(path.join(repoRoot, rel), 'utf8'))
		total += count
		const ceiling = ceilings[rel] ?? 0
		if (count > ceiling) {
			violations.push(
				`${rel} has ${count} raw D1 SQL site(s) (ceiling ${ceiling}). Use typed Drizzle queries.`,
			)
		} else if (count < ceiling) {
			violations.push(
				`${rel} dropped to ${count} raw site(s); lower its ceiling in scripts/db/d1-raw-sql-ratchet.json.`,
			)
		}
	}
	for (const rel of Object.keys(ceilings)) {
		if (!files.includes(rel)) violations.push(`Stale ratchet entry ${rel}; remove it.`)
	}
	violations.push(...checkRemoteWranglerD1())
	return { total, violations }
}

if (import.meta.main) {
	const { total, violations } = checkD1SqlRatchet()
	if (violations.length > 0) {
		console.error(`db:sql-ratchet failed:\n- ${violations.join('\n- ')}`)
		process.exit(1)
	}
	console.log(
		`db:sql-ratchet passed (${total} allowed raw D1 SQL site(s); no stray remote Wrangler D1 commands).`,
	)
}
