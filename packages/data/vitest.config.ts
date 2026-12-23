import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
	const migrations = await readD1Migrations(path.join(import.meta.dirname, 'migrations'))
	return {
		plugins: [
			cloudflareTest({
				miniflare: {
					compatibilityDate: '2026-12-01',
					compatibilityFlags: ['nodejs_compat'],
					d1Databases: ['DB'],
					bindings: { TEST_MIGRATIONS: migrations },
				},
			}),
		],
		test: {
			name: 'hare-data',
			include: ['test/**/*.test.ts'],
			// Avoid fetchWarmModules inlining the module graph into one WebSocket frame (workerd 1009, #392).
			fsModuleCache: false,
			maxWorkers: 3,
			sequence: { groupOrder: 4 },
			// D1 + fast-check integration tests can exceed 5s under load.
			testTimeout: 30_000,
		},
	}
})
