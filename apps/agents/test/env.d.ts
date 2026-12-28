import type { D1Migration } from 'cloudflare:test'

declare global {
	namespace Cloudflare {
		interface Env {
			TEST_MIGRATIONS: D1Migration[]
			RECORD_PROTOCOL_FIXTURES: string
		}
	}
	// The global Env too, so `Think<Env>` still satisfies `Cloudflare.Env` in the test program.
	interface Env {
		TEST_MIGRATIONS: D1Migration[]
		RECORD_PROTOCOL_FIXTURES: string
	}

	// Vite's `import.meta.glob`, which the test reads the protocol fixtures with.
	interface ImportMeta {
		glob<T>(pattern: string, options: { eager: true; import: 'default' }): Record<string, T>
	}
}
