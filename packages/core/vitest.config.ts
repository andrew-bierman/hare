import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
	const migrations = await readD1Migrations(path.join(import.meta.dirname, '../data/migrations'))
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
			name: 'hare-core',
			include: ['test/**/*.test.ts'],
			fsModuleCache: false,
			maxWorkers: 3,
			sequence: { groupOrder: 5 },
			testTimeout: 30_000,
		},
	}
})
