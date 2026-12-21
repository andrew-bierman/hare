import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

const revampApps = ['apps/hare-web', 'apps/hare-agents']
// Pure packages share one project with no bindings; packages/data has its own (D1 + migrations).
const purePackages = ['packages/definition', 'packages/kit', 'packages/templates']

export default defineConfig({
	define: {
		'process.env.NODE_ENV': JSON.stringify('test'),
		'process.env.VITE_APP_URL': JSON.stringify('http://localhost:3000'),
	},
	test: {
		globals: true,
		env: {
			NODE_ENV: 'test',
			VITE_APP_URL: 'http://localhost:3000',
		},
		exclude: ['node_modules/**', '**/node_modules/**', 'e2e/**', '**/e2e/**', '**/*.spec.ts'],
		projects: [
			...revampApps,
			'packages/data',
			{
				// The D1 tooling (db:check) runs bun and drizzle-kit, so it tests in Node.
				test: {
					name: 'hare-scripts',
					include: ['scripts/*.test.ts', 'scripts/db/*.test.ts'],
					environment: 'node',
					testTimeout: 60_000,
				},
			},
			{
				// Pure packages test in workerd too, with no bindings.
				plugins: [
					cloudflareTest({
						miniflare: { compatibilityDate: '2026-12-01', compatibilityFlags: ['nodejs_compat'] },
					}),
				],
				test: {
					name: 'hare-packages',
					include: purePackages.map((dir) => `${dir}/**/*.test.ts`),
					maxWorkers: 3,
					sequence: { groupOrder: 3 },
				},
			},
		],
		coverage: {
			provider: 'v8',
			reporter: ['text', 'json', 'html', 'lcov'],
			reportsDirectory: './coverage',
			exclude: [
				'node_modules/**',
				'**/node_modules/**',
				'**/*.test.ts',
				'**/*.spec.ts',
				'**/e2e/**',
				'**/__tests__/**',
				'**/dist/**',
				'**/coverage/**',
				'**/*.config.ts',
				'**/*.config.js',
				'**/types.ts',
				'**/cloudflare-env.d.ts',
				'**/db/schema/**',
				'**/db/client.ts',
				'**/db/index.ts',
			],
		},
	},
})
