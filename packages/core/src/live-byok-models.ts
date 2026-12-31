// The own-key models a picker offers, read from live lists so a new model shows up without a code change: what
// each vendor lists on the organization's stored key, and for vendors without a key the public models.dev catalog.
// The catalog also says when a model was released and what it outputs, which the vendors' lists mostly do not.
import { getOrgProviderKeyForRequest, listOrgProviderKeys } from '@hare/data'
import {
	BYOK_VENDORS,
	byokLiveApi,
	byokModels,
	byokProvidersOf,
	byokSpeechApi,
	isByokVendor,
	type ListedVendorModels,
} from '@hare/definition'
import type { VendorModelKind } from '@hare/kit/browser'
import { type ListedModel, listProviderModels, readJson } from './byok-model-list'
import type { OperationDeps } from './operation'

/** An open model database (https://models.dev), keyed `<provider>/<model>`. The request says nothing of who asks. */
const MODELS_DEV_URL = 'https://models.dev/models.json'
/** How old a list may be before the next reader starts a refresh; the reader still gets the stored one. */
const FRESH_MS = 10 * 60_000
/** A list this old is not served: the reader waits for a new one. */
const EXPIRED_MS = 24 * 60 * 60_000
/** Settings and the new-agent dialog wait at most this long for a list no isolate has yet. */
const TIMEOUT_MS = 3000
const MAX_CACHED_LISTS = 500
/** Newest models suggested for a vendor the organization has no key for. */
const MAX_WITHOUT_KEY = 10

interface PublicModel extends ListedModel {
	/** Whether it answers in text alone and calls tools: what an agent's chat model must do. */
	chat: boolean
}
type PublicCatalog = ReadonlyMap<string, PublicModel>

const NO_CATALOG: PublicCatalog = new Map()

const cache = new Map<string, { at: number; value: unknown }>()

/** Empties the per-isolate lists (for tests). */
export function clearLiveModelCache() {
	cache.clear()
}

/**
 * Serves `load`'s last good answer and refreshes it in the background once stale. A failed load (null) is not
 * stored, so the last good list stays and the next reader tries again. Only answers are kept, never promises:
 * a Worker cannot await another request's I/O.
 */
async function cached<T>(options: {
	key: string
	load: () => Promise<T | null>
	background?: OperationDeps['background']
}): Promise<T | null> {
	const { key, load, background } = options
	const hit = cache.get(key) as { at: number; value: T } | undefined
	const age = hit ? Date.now() - hit.at : Number.POSITIVE_INFINITY
	if (hit && age <= FRESH_MS) return hit.value
	const refresh = async () => {
		const value = await load().catch(() => null)
		if (value === null) return null
		cache.delete(key)
		if (cache.size >= MAX_CACHED_LISTS) cache.delete(cache.keys().next().value as string)
		cache.set(key, { at: Date.now(), value })
		return value
	}
	if (hit && age <= EXPIRED_MS && background) {
		background(refresh())
		return hit.value
	}
	return (await refresh()) ?? hit?.value ?? null
}

function parsePublicCatalog(body: unknown): PublicCatalog | null {
	if (!body || typeof body !== 'object') return null
	const catalog = new Map<string, PublicModel>()
	for (const [id, entry] of Object.entries(body)) {
		if (!isByokVendor(id.slice(0, id.indexOf('/')))) continue
		if (!entry || typeof entry !== 'object') continue
		const { name, release_date, tool_call, modalities } = entry as Record<string, unknown>
		const output = (modalities as { output?: unknown } | undefined)?.output
		catalog.set(id, {
			id,
			label: typeof name === 'string' && name ? name : id.slice(id.indexOf('/') + 1),
			...(typeof release_date === 'string' && { released: release_date }),
			chat: tool_call === true && Array.isArray(output) && output.join() === 'text',
		})
	}
	return catalog.size > 0 ? catalog : null
}

async function publicCatalog(ctx: OperationDeps): Promise<PublicCatalog> {
	const { fetch: send } = ctx
	if (!send) return NO_CATALOG
	const catalog = await cached({
		key: MODELS_DEV_URL,
		background: ctx.background,
		load: async () => {
			const response = await send(MODELS_DEV_URL, {
				method: 'GET',
				headers: { accept: 'application/json' },
				redirect: 'manual',
				signal: AbortSignal.timeout(TIMEOUT_MS),
			})
			if (!response.ok) {
				await response.body?.cancel().catch(() => {})
				return null
			}
			return parsePublicCatalog(await readJson(response))
		},
	})
	return catalog ?? NO_CATALOG
}

/** Names of models that do a different job from chat, for those the public catalog does not know yet. */
const NOT_CHAT =
	/embed|image|banana|imagen|veo|lyria|genie|omni|robotics|computer-use|deep-research|antigravity|moderation|dall-e|sora|audio|realtime|translate|babbage|davinci|-instruct/i
/** Models that chat by the catalog's measure but are made for another job. */
const SPECIALIZED = /robotics|computer-use|deep-research/i

/** What Hare can use a listed model for, or null for a job it has none for. */
function kindOf(id: string, catalog: PublicCatalog): VendorModelKind | null {
	if (/translate/i.test(id)) return null
	if (/(?:^|[-/])(?:tts|speech)(?:-|$)/i.test(id)) {
		return byokSpeechApi({ kind: 'tts', modelId: id }) ? 'tts' : null
	}
	if (/transcri|whisper/i.test(id)) {
		return byokSpeechApi({ kind: 'stt', modelId: id }) ? 'stt' : null
	}
	if (byokLiveApi({ modelId: id })) return 'live'
	const known = catalog.get(id)
	if (known) return known.chat && !SPECIALIZED.test(id) ? 'chat' : null
	return NOT_CHAT.test(id) ? null : 'chat'
}

/** Whether `id` is `base` with a date or a word added (`-20260101`, `-fast`); a short number is a new version. */
const isVariant = (id: string, base: string) =>
	id.startsWith(`${base}-`) && /^(?:\d{6,}|[a-z])/i.test(id.slice(base.length + 1))

/** Newest first. A model nobody has dated yet is taken for new, unless it is a variant of a dated one. */
function newestFirst(models: readonly ListedModel[], catalog: PublicCatalog): ListedModel[] {
	const dateOf = new Map(
		models.map((m) => [m.id, catalog.get(m.id)?.released ?? m.released ?? null] as const),
	)
	const dated = [...dateOf].filter(([, date]) => date !== null)
	const released = (id: string) => {
		const own = dateOf.get(id)
		if (own) return own
		const [base] = dated
			.filter(([other]) => isVariant(id, other))
			.sort(([a], [b]) => b.length - a.length)
		return base?.[1] ?? '9999'
	}
	return models
		.map((model) => ({ model, date: released(model.id) }))
		.sort(
			(a, b) =>
				b.date.localeCompare(a.date) ||
				b.model.id.localeCompare(a.model.id, 'en', { numeric: true }),
		)
		.map(({ model }) => model)
}

/** The chat models in a provider's list, newest first. A gateway's own list is only ordered. */
export async function chatModelsOf(options: {
	ctx: OperationDeps
	provider: string
	models: readonly ListedModel[]
}): Promise<ListedModel[]> {
	const { ctx, provider, models } = options
	if (!isByokVendor(provider)) {
		return models.some((m) => m.released) ? newestFirst(models, NO_CATALOG) : [...models]
	}
	const catalog = await publicCatalog(ctx)
	return newestFirst(
		models.filter((m) => kindOf(m.id, catalog) === 'chat'),
		catalog,
	)
}

function byKind(models: readonly ListedModel[], catalog: PublicCatalog) {
	const kinds: Record<VendorModelKind, ListedModel[]> = { chat: [], tts: [], stt: [], live: [] }
	for (const model of newestFirst(models, catalog)) {
		const kind = kindOf(model.id, catalog)
		if (kind) kinds[kind].push(model)
	}
	return kinds
}

/** The newest chat models a vendor has by the public catalog, one per model: no dated or tuned variants. */
function suggestedWithoutKey(provider: string, catalog: PublicCatalog) {
	const chat = [...catalog.values()].filter(
		(m) => m.id.startsWith(`${provider}/`) && kindOf(m.id, catalog) === 'chat',
	)
	const base = chat.filter((m) => !chat.some((other) => isVariant(m.id, other.id)))
	return { chat: newestFirst(base, catalog).slice(0, MAX_WITHOUT_KEY) }
}

/** An organization's own-key providers and every model to offer on them. */
export async function byokForOrg(ctx: OperationDeps, organizationId: string) {
	const [keys, catalog] = await Promise.all([
		listOrgProviderKeys(ctx.db, { organizationId }),
		publicCatalog(ctx),
	])
	const providers = byokProvidersOf(keys)
	const kek = ctx.byokKek?.trim() || ctx.webhookKek?.trim()
	const listed: ListedVendorModels = new Map(
		await Promise.all(
			BYOK_VENDORS.map(async (provider) => {
				const key = keys.find((k) => k.provider === provider && k.status === 'active')
				const models =
					key && kek && ctx.fetch
						? await cached({
								key: `${key.id}:${key.updatedAt.getTime()}`,
								background: ctx.background,
								load: async () => {
									const secret = await getOrgProviderKeyForRequest(ctx.db, {
										organizationId,
										provider,
										kek,
									})
									if (secret.status !== 'ok') return null
									const list = await listProviderModels({
										provider,
										apiKey: secret.apiKey,
										gatewayToken: secret.gatewayToken,
										baseUrl: secret.baseUrl,
										hareHosts: ctx.hareHosts,
										fetch: ctx.fetch,
										timeoutMs: TIMEOUT_MS,
									})
									return list.models.length > 0 ? list.models : null
								},
							})
						: null
				return [
					provider,
					models ? byKind(models, catalog) : suggestedWithoutKey(provider, catalog),
				] as const
			}),
		),
	)
	return {
		providers,
		models: byokModels({ activeProviders: providers.activeProviders, listed }),
	}
}
