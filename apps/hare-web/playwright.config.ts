import { defineConfig, devices } from '@playwright/test'

// hare-web end to end against `vite dev` (both Workers, local D1) with HARE_E2E=1: hare-agents' test
// Worker answers with stub models, and state lives in .wrangler/e2e. Needs .dev.vars with
// BETTER_AUTH_SECRET and BETTER_AUTH_URL=http://localhost:5173 (see .dev.vars.example).
const baseURL = 'http://localhost:5173'

export default defineConfig({
	testDir: 'e2e',
	testMatch: '*.e2e.ts',
	globalSetup: './e2e/global-setup.ts',
	timeout: 60_000,
	expect: { timeout: 15_000 },
	workers: 2,
	retries: process.env.CI ? 1 : 0,
	forbidOnly: Boolean(process.env.CI),
	reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
	use: { baseURL, trace: 'retain-on-failure' },
	projects: [
		{ name: 'desktop', use: { ...devices['Desktop Chrome'] } },
		{ name: 'phone', use: { ...devices['Pixel 7'] } },
		// WebKit on an iPhone, for the iOS layout: needs `playwright install webkit`, so it is opt-in until CI
		// installs it too (HARE_E2E_WEBKIT=1).
		...(process.env.HARE_E2E_WEBKIT === '1'
			? [{ name: 'iphone', use: { ...devices['iPhone 14'] } }]
			: []),
	],
	webServer: {
		command:
			'wrangler d1 migrations apply hare-db --local --persist-to .wrangler/e2e && vite dev --port 5173 --strictPort',
		url: baseURL,
		env: { HARE_E2E: '1', HARE_LAUNCHED: process.env.HARE_LAUNCHED ?? 'false' },
		reuseExistingServer: !process.env.CI,
		timeout: 180_000,
	},
})
