// check:client-bundle: verifies server-only packages do not leak into hare-web's client JS bundle.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const repoRoot = path.resolve(import.meta.dirname, '..')
const DEFAULT_ASSETS_DIR = path.join(repoRoot, 'apps/hare-web/dist/client/assets')
export const FORBIDDEN_CLIENT_TOKENS = ['elysia', 'drizzle-orm', 'better-auth/api'] as const

export function checkClientBundleDir(assetsDir = DEFAULT_ASSETS_DIR): string[] {
	if (!existsSync(assetsDir)) {
		return [`Client bundle directory not found: ${assetsDir}. Run apps/hare-web build first.`]
	}
	const jsFiles = readdirSync(assetsDir).filter((name) => name.endsWith('.js'))
	if (jsFiles.length === 0) {
		return [`No .js files found in ${assetsDir}.`]
	}
	const violations: string[] = []
	for (const name of jsFiles) {
		const content = readFileSync(path.join(assetsDir, name), 'utf8')
		for (const token of FORBIDDEN_CLIENT_TOKENS) {
			if (content.includes(token)) {
				violations.push(
					`apps/hare-web/dist/client/assets/${name} contains server-only token '${token}'; keep it behind a .server.ts module.`,
				)
			}
		}
	}
	return violations
}

if (import.meta.main) {
	const violations = checkClientBundleDir()
	if (violations.length > 0) {
		console.error(`check:client-bundle failed (${violations.length} violation(s)):`)
		for (const v of violations) console.error(`- ${v}`)
		process.exit(1)
	}
	console.log('check:client-bundle passed (no server-only packages in client assets).')
}
