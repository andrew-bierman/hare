import path from 'node:path'
import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	resolve: { tsconfigPaths: true },
	plugins: [
		cloudflareTest({
			wrangler: { configPath: path.join(import.meta.dirname, 'test/wrangler.jsonc') },
		}),
		tanstackStart(),
		react(),
	],
	test: {
		name: 'hare-web',
		include: ['test/**/*.test.ts'],
		maxWorkers: 3,
		// Projects with their own maxWorkers run as separate groups.
		sequence: { groupOrder: 1 },
		// The first request loads the whole Worker in workerd.
		testTimeout: 30_000,
	},
})
