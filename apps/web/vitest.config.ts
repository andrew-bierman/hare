import path from 'node:path'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig(async () => {
	const migrations = await readD1Migrations(
		path.join(import.meta.dirname, '../../packages/data/migrations'),
	)
	return {
		define: {
			__HARE_BUILD__: JSON.stringify('test-build'),
		},
		resolve: { tsconfigPaths: true },
		plugins: [
			cloudflareTest({
				wrangler: { configPath: path.join(import.meta.dirname, 'test/wrangler.jsonc') },
				miniflare: {
					// Provider and model catalog requests never leave the test run.
					outboundService: () => new Response(null, { status: 503 }),
					bindings: { TEST_MIGRATIONS: migrations },
					// Stands in for hare-agents: echoes what reached it.
					serviceBindings: {
						HARE_AGENTS: (request: Request) =>
							Response.json({ agents: new URL(request.url).pathname }),
					},
				},
			}),
			tanstackStart(),
			react(),
		],
		test: {
			name: 'hare-web',
			include: ['test/**/*.test.ts'],
			// Avoid fetchWarmModules inlining the module graph into one WebSocket frame (workerd 1009, #392).
			fsModuleCache: false,
			maxWorkers: 3,
			// Projects with their own maxWorkers run as separate groups.
			sequence: { groupOrder: 1 },
			// The first request loads the whole Worker in workerd; allow it to converge under heavy load.
			testTimeout: 90_000,
		},
	}
})
