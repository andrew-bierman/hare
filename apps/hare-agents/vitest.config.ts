import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import agents from 'agents/vite'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
	const migrations = await readD1Migrations(
		path.join(import.meta.dirname, '../../packages/data/migrations'),
	)
	return {
		plugins: [
			agents(),
			cloudflareTest({
				wrangler: { configPath: path.join(import.meta.dirname, 'test/wrangler.jsonc') },
				additionalExports: { CodemodeRuntime: 'DurableObject' },
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						// Set to re-record the client protocol fixtures (with `vitest -u`).
						RECORD_PROTOCOL_FIXTURES: process.env.RECORD_PROTOCOL_FIXTURES ?? '',
					},
				},
			}),
		],
		test: {
			name: 'hare-agents',
			include: ['test/**/*.test.ts'],
			// Avoid fetchWarmModules inlining the module graph into one WebSocket frame (workerd 1009, #392).
			fsModuleCache: false,
			maxWorkers: 2,
			// Projects with their own maxWorkers run as separate groups.
			sequence: { groupOrder: 2 },
			// The first request loads the whole Worker in workerd.
			testTimeout: 30_000,
		},
	}
})
