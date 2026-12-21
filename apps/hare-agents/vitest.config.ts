import path from 'node:path'
import { cloudflareTest } from '@cloudflare/vitest-plugin'
import agents from 'agents/vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	plugins: [
		agents(),
		cloudflareTest({
			wrangler: { configPath: path.join(import.meta.dirname, 'test/wrangler.jsonc') },
		}),
	],
	test: {
		name: 'hare-agents',
		include: ['test/**/*.test.ts'],
		maxWorkers: 3,
		// Projects with their own maxWorkers run as separate groups.
		sequence: { groupOrder: 2 },
		// The first request loads the whole Worker in workerd.
		testTimeout: 30_000,
	},
})
