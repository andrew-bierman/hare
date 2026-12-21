import type { D1Migration } from 'cloudflare:test'
import type * as worker from './worker'

declare global {
	namespace Cloudflare {
		interface GlobalProps {
			mainModule: typeof worker
		}
		interface Env {
			TEST_MIGRATIONS: D1Migration[]
		}
	}
}
