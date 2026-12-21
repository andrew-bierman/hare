import { env, waitUntil } from 'cloudflare:workers'
import { type Db, ensureFreshCatalog } from '@hare/data'
import { fetchCatalog, type ModelSearch } from '@hare/kit'

/** Serves the stored catalog, refreshing it from Workers AI: inline when empty, in the background when stale. */
export async function ensureCatalogFresh(db: Db, ai: ModelSearch | undefined = env.AI) {
	if (!ai) return
	await ensureFreshCatalog(db, () => fetchCatalog(ai), { background: waitUntil })
}
