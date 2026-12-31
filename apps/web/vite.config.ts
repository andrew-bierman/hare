import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import agents from 'agents/vite'
import { defaultClientConditions, defaultServerConditions, defineConfig } from 'vite'

const buildId = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.GITHUB_SHA ?? Date.now().toString()

export default defineConfig(({ command }) => {
	// Playwright E2E (e2e/): hare-agents' test Worker with stub models, and a database of its own. Dev
	// server only, so a build never carries its test key or its disabled rate limits.
	const e2e = command === 'serve' && Boolean(process.env.HARE_E2E)
	// Portless sets PORTLESS_URL (e.g. https://hare-web.localhost or https://<branch>.hare-web.localhost).
	// Pass it to both Workers in dev so Better Auth, trustedOrigins, GitHub OAuth callbacks, and
	// hare-agents' connect-token/Origin checks share the exact portless origin.
	// Note: .dev.vars still overrides wrangler vars if BETTER_AUTH_URL / HARE_WEB_ORIGIN are set there.
	const devOrigin =
		command === 'serve' && !e2e ? process.env.PORTLESS_URL?.trim().replace(/\/+$/, '') : undefined

	return {
		define: {
			__HARE_BUILD__: JSON.stringify(buildId),
		},
		// Moodbots is a git dependency without built output; this condition of its own picks the source.
		resolve: { tsconfigPaths: true, conditions: ['moodbots/source', ...defaultClientConditions] },
		ssr: { resolve: { conditions: ['moodbots/source', ...defaultServerConditions] } },
		plugins: [
			// Transforms the agent classes' decorators in the auxiliary hare-agents Worker.
			agents(),
			cloudflare({
				viteEnvironment: { name: 'ssr' },
				// One `vite dev` serves both Workers; hare-agents deploys on its own.
				auxiliaryWorkers: [
					{
						configPath: e2e ? '../agents/test/wrangler.e2e.jsonc' : '../agents/wrangler.jsonc',
						...(devOrigin && {
							config: (config) => ({
								vars: { ...config.vars, HARE_WEB_ORIGIN: devOrigin },
							}),
						}),
					},
				],
				...(e2e && {
					persistState: { path: '.wrangler/e2e' },
					// Offline: no Cloudflare login, so hare-web's Workers AI binding stays unbound.
					remoteBindings: false,
					// The landing page is checked both ways: HARE_LAUNCHED=true bunx playwright test landing.
					config: (config) => ({
						vars: {
							...config.vars,
							HARE_LAUNCHED: process.env.HARE_LAUNCHED ?? 'false',
							// Every test shares one IP, so the per-IP limits would refuse a busy run.
							HARE_RL_ENABLED: 'false',
							// Public test key (test/wrangler.jsonc has the same one), so MCP header secrets can be saved.
							MCP_SECRET_KEK: 'dGVzdC1rZWstMzItYnl0ZXMtb25seS1mb3ItdGVzdHM=',
							// Public test key too; hare-agents' wrangler.e2e.jsonc has the same one and reads the secrets back.
							WEBHOOK_KEK: 'ZTJlLXdlYmhvb2sta2VrLW9ubHktZm9yLXRlc3RzISE=',
						},
					}),
				}),
				...(devOrigin && {
					config: (config) => ({
						vars: { ...config.vars, BETTER_AUTH_URL: devOrigin },
					}),
				}),
			}),
			tailwindcss(),
			tanstackStart(),
			react(),
		],
	}
})
