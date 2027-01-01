// Component layout tests in a real browser: jsdom has no layout, and workerd has no DOM.
import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { playwright } from '@vitest/browser-playwright'
import { defaultClientConditions } from 'vite'
import { defineConfig } from 'vitest/config'

export default defineConfig({
	define: {
		__HARE_BUILD__: JSON.stringify('test-build'),
		'process.env.NODE_ENV': JSON.stringify('test'),
	},
	resolve: {
		tsconfigPaths: true,
		conditions: ['moodbots/source', ...defaultClientConditions],
		// The Start compiler and the server half of isomorphic code have no place in a component test.
		alias: [/^@tanstack\/react-start(\/server)?$/, /^\.\/(api\.server|auth-guards)$/].map(
			(find) => ({
				find,
				replacement: path.join(import.meta.dirname, 'test/components/server-stub.ts'),
			}),
		),
	},
	plugins: [tailwindcss(), react()],
	// Find every dependency before the first test: a late optimize reloads the page mid-run.
	optimizeDeps: {
		entries: ['test/components/**/*.tsx'],
	},
	test: {
		name: 'hare-web-components',
		include: ['test/components/**/*.test.tsx'],
		setupFiles: ['test/components/setup.ts'],
		testTimeout: 30_000,
		maxWorkers: 3,
		browser: {
			enabled: true,
			headless: true,
			provider: playwright(),
			screenshotFailures: false,
			instances: [{ browser: 'chromium' }],
		},
	},
})
