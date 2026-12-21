declare namespace Cloudflare {
	interface Env {
		TEST_MIGRATIONS: import('cloudflare:test').D1Migration[]
	}
}
// The global Env too, so `Think<Env>` still satisfies `Cloudflare.Env` in the test program.
interface Env {
	TEST_MIGRATIONS: import('cloudflare:test').D1Migration[]
}
