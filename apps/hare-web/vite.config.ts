import { cloudflare } from '@cloudflare/vite-plugin'
import tailwindcss from '@tailwindcss/vite'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import react from '@vitejs/plugin-react'
import agents from 'agents/vite'
import { defineConfig } from 'vite'

export default defineConfig({
	resolve: { tsconfigPaths: true },
	plugins: [
		// Transforms the agent classes' decorators in the auxiliary hare-agents Worker.
		agents(),
		cloudflare({
			viteEnvironment: { name: 'ssr' },
			// One `vite dev` serves both Workers; hare-agents deploys on its own.
			auxiliaryWorkers: [{ configPath: '../hare-agents/wrangler.jsonc' }],
		}),
		tailwindcss(),
		tanstackStart(),
		react(),
	],
})
