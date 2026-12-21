import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import agents from 'agents/vite'
import { defineConfig } from 'vite'

// Playwright E2E (e2e/): hare-agents' test Worker with stub models, and a database of its own.
const e2e = Boolean(process.env.HARE_E2E)
const buildId = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.GITHUB_SHA ?? Date.now().toString()

export default defineConfig({
	define: {
		__HARE_BUILD__: JSON.stringify(buildId),
	},
	resolve: { tsconfigPaths: true },
	plugins: [
		// Transforms the agent classes' decorators in the auxiliary hare-agents Worker.
		agents(),
		cloudflare({
			viteEnvironment: { name: 'ssr' },
			// One `vite dev` serves both Workers; hare-agents deploys on its own.
			auxiliaryWorkers: [
				{
					configPath: e2e
						? '../hare-agents/test/wrangler.e2e.jsonc'
						: '../hare-agents/wrangler.jsonc',
				},
			],
			...(e2e && {
				persistState: { path: '.wrangler/e2e' },
				// Offline: no Cloudflare login, so hare-web's Workers AI binding stays unbound.
				remoteBindings: false,
				// The landing page is checked both ways: HARE_LAUNCHED=true bunx playwright test landing.
				config: (config) => ({
					vars: { ...config.vars, HARE_LAUNCHED: process.env.HARE_LAUNCHED ?? 'false' },
				}),
			}),
		}),
		tailwindcss(),
		tanstackStart(),
		react(),
	],
})
