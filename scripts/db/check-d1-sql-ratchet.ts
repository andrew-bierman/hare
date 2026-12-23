// db:sql-ratchet: only scripts/check-pending-migrations.sh (the deploy gate) may run remote Wrangler D1 commands.
// (Raw D1 SQL in TS/JS is enforced by `bun lint` via eslint/no-restricted-syntax in bunfig.toml.)
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '../..')

export const REMOTE_WRANGLER_D1_ALLOWLIST = new Set(['scripts/check-pending-migrations.sh'])

const REMOTE_WRANGLER_D1 =
	/wrangler(?:\s+\S+)*\s+d1\s+(?:--remote\s+(?:migrations\s+apply|execute)|(?:migrations\s+apply|execute)[^\n]*--remote)/g

function walk(dir: string): string[] {
	if (!existsSync(dir)) return []
	return readdirSync(dir).flatMap((entry) => {
		const full = path.join(dir, entry)
		if (statSync(full).isDirectory()) return entry === 'node_modules' ? [] : walk(full)
		return [path.relative(repoRoot, full).split(path.sep).join('/')]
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
		...walk(path.join(root, 'scripts')),
		...walk(path.join(root, '.github', 'workflows')),
	].filter((rel) => existsSync(path.join(root, rel)) && !allowlist.has(rel))
	return files.flatMap((rel) => {
		const text = readFileSync(path.join(root, rel), 'utf8').replace(/\\\r?\n/g, ' ')
		const hit = text.match(REMOTE_WRANGLER_D1)?.[0]
		return hit
			? [
					`${rel} runs a remote Wrangler D1 command (${hit}). Use scripts/check-pending-migrations.sh.`,
				]
			: []
	})
}

if (import.meta.main) {
	const violations = checkRemoteWranglerD1()
	if (violations.length > 0) {
		console.error(`db:sql-ratchet failed:\n- ${violations.join('\n- ')}`)
		process.exit(1)
	}
	console.log('db:sql-ratchet passed (no stray remote Wrangler D1 commands).')
}
