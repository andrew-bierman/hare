import { CUSTOM_PROVIDER_PREFIX, type FetchedCatalog, ttsSpeakers } from '@hare/kit'
import {
	and,
	eq,
	gte,
	inArray,
	isNotNull,
	isNull,
	like,
	lt,
	ne,
	notLike,
	or,
	sql,
} from 'drizzle-orm'
import { catalogFetchedAt } from './agents'
import type { Db } from './index'
import { modelCatalog, type modelKinds } from './schema'

/** How stale the stored catalog may get before a reader triggers a background refresh. */
const DEFAULT_CATALOG_MAX_AGE_MS = 5 * 60 * 1000
const inflightRefreshes = new WeakMap<object, Promise<number>>()

function refreshCacheKey(db: Db): object {
	return (db as { $client?: object }).$client ?? db
}

export type ModelKind = (typeof modelKinds)[number]
type CatalogRow = typeof modelCatalog.$inferInsert

/** USD to integer micro-USD. toPrecision(15) drops float noise (0.0077 * 1e6 = 7699.999…) before rounding. */
export function toMicroUsd(usd: number): number {
	if (!Number.isFinite(usd)) throw new RangeError(`Expected a finite USD amount, got ${usd}`)
	return Math.round(Number((usd * 1_000_000).toPrecision(15))) || 0
}

function toChatRow(
	m: FetchedCatalog['models'][number],
	source: 'workers-ai' | 'gateway',
	fetchedAt: Date,
): CatalogRow {
	return {
		id: m.id,
		kind: 'chat',
		source,
		label: m.label,
		price: m.price
			? {
					input: toMicroUsd(m.price.input),
					cachedInput: toMicroUsd(m.price.cachedInput),
					output: toMicroUsd(m.price.output),
					...(m.price.cacheWrite !== null &&
						m.price.cacheWrite !== undefined && { cacheWrite: toMicroUsd(m.price.cacheWrite) }),
				}
			: null,
		contextWindow: m.contextWindow,
		functionCalling: m.functionCalling,
		maxOutputTokens: m.maxOutputTokens,
		supportsVision: m.supportsVision,
		supportsStructuredOutput: m.supportsStructuredOutput,
		supportsReasoning: m.supportsReasoning,
		cacheWrite: m.cacheWrite === null ? null : toMicroUsd(m.cacheWrite),
		efforts: [...m.efforts],
		voices: null,
		deprecationDate: m.deprecationDate,
		fetchedAt,
	}
}

/**
 * Rows per multi-row `INSERT ... ON CONFLICT DO UPDATE` statement in `refreshCatalog`.
 * `model_catalog` has 16 columns, so 6 rows bind 96 parameters — safely within D1's 100-parameter limit
 * while cutting batch statement count by 6×.
 */
const CATALOG_UPSERT_CHUNK = 6

const CATALOG_CONFLICT_SET = {
	kind: sql.raw('excluded.kind'),
	source: sql.raw('excluded.source'),
	label: sql.raw('excluded.label'),
	price: sql.raw('excluded.price'),
	contextWindow: sql.raw('excluded.context_window'),
	functionCalling: sql.raw('excluded.function_calling'),
	maxOutputTokens: sql.raw('excluded.max_output_tokens'),
	supportsVision: sql.raw('excluded.supports_vision'),
	supportsStructuredOutput: sql.raw('excluded.supports_structured_output'),
	supportsReasoning: sql.raw('excluded.supports_reasoning'),
	cacheWrite: sql.raw('excluded.cache_write'),
	efforts: sql.raw('excluded.efforts'),
	voices: sql.raw('excluded.voices'),
	deprecationDate: sql.raw('excluded.deprecation_date'),
	fetchedAt: sql.raw('excluded.fetched_at'),
}

function pushVoiceRows(
	rows: CatalogRow[],
	kind: 'tts' | 'stt',
	list: FetchedCatalog['tts'],
	fetchedAt: Date,
) {
	for (const m of list) {
		const speakers = kind === 'tts' ? ttsSpeakers(m.id) : []
		rows.push({
			id: m.id,
			kind,
			source: 'workers-ai',
			label: m.label,
			price: m.price ? { [m.price.unit]: toMicroUsd(m.price.usd) } : null,
			contextWindow: null,
			functionCalling: false,
			maxOutputTokens: null,
			supportsVision: false,
			supportsStructuredOutput: false,
			supportsReasoning: false,
			cacheWrite: null,
			efforts: null,
			voices: speakers.length > 0 ? [...speakers] : null,
			deprecationDate: null,
			fetchedAt,
		})
	}
}

function toRows(fetched: FetchedCatalog, fetchedAt: Date): CatalogRow[] {
	const rows: CatalogRow[] = []
	for (const m of fetched.models) rows.push(toChatRow(m, 'workers-ai', fetchedAt))
	if (fetched.gatewayModels) {
		for (const m of fetched.gatewayModels) rows.push(toChatRow(m, 'gateway', fetchedAt))
	}
	pushVoiceRows(rows, 'tts', fetched.tts, fetchedAt)
	pushVoiceRows(rows, 'stt', fetched.stt, fetchedAt)
	return rows
}

/**
 * Upsert every chat (Workers AI and optional AI Gateway), TTS and STT model from a `fetchCatalog` result
 * in one D1 batch. Rows for a fetched source that the fetch no longer lists are removed in the same batch;
 * when `gatewayModels` is omitted (`undefined`), existing gateway rows are preserved. Public gateway rows are
 * also preserved when `gatewayModelsIncomplete` is true, and custom provider rows (`custom-<slug>/<model>`) when
 * `customProviderModelsIncomplete` is. If `fetched` is missing or contains no models, nothing is written so the
 * last good catalog stays.
 */
export async function refreshCatalog(
	db: Db,
	fetched: FetchedCatalog | null | undefined,
	now: Date = new Date(),
): Promise<number> {
	if (!fetched) return 0
	const rows = toRows(fetched, now)
	if (rows.length === 0) return 0
	const stmts = []
	for (let i = 0; i < rows.length; i += CATALOG_UPSERT_CHUNK) {
		stmts.push(
			db
				.insert(modelCatalog)
				.values(rows.slice(i, i + CATALOG_UPSERT_CHUNK))
				.onConflictDoUpdate({
					target: modelCatalog.id,
					set: CATALOG_CONFLICT_SET,
				}),
		)
	}
	const prunes = [
		db
			.delete(modelCatalog)
			.where(and(eq(modelCatalog.source, 'workers-ai'), lt(modelCatalog.fetchedAt, now))),
	]
	if (fetched.gatewayModels !== undefined) {
		const customIds = `${CUSTOM_PROVIDER_PREFIX}%`
		const listed = [
			...(fetched.gatewayModelsIncomplete ? [] : [notLike(modelCatalog.id, customIds)]),
			...(fetched.customProviderModelsIncomplete ? [] : [like(modelCatalog.id, customIds)]),
		]
		for (const ids of listed) {
			prunes.push(
				db
					.delete(modelCatalog)
					.where(and(eq(modelCatalog.source, 'gateway'), ids, lt(modelCatalog.fetchedAt, now))),
			)
		}
	}
	// Upserts stamp fetchedAt = now first, so the prune only hits rows this fetch did not list.
	const [first, ...rest] = stmts
	await db.batch([first, ...rest, ...prunes])
	return rows.length
}

/**
 * Keeps `model_catalog` fresh for readers (stale-while-revalidate). Empty: refreshes and waits, so a
 * fresh database never shows an empty picker. Older than `maxAgeMs`: starts a refresh and hands it to
 * `background` (e.g. `waitUntil`) so the reader gets the stored copy immediately; without
 * `background` it waits. At most one refresh runs per isolate; failures are logged and readers keep
 * the last good catalog.
 */
export async function ensureFreshCatalog(
	db: Db,
	fetch: () => Promise<FetchedCatalog | null>,
	options: { now?: Date; maxAgeMs?: number; background?: (refresh: Promise<number>) => void } = {},
): Promise<void> {
	const { now = new Date(), maxAgeMs = DEFAULT_CATALOG_MAX_AGE_MS, background } = options
	const fetchedAt = await catalogFetchedAt(db)
	if (fetchedAt !== null && now.getTime() - fetchedAt.getTime() <= maxAgeMs) return
	const key = refreshCacheKey(db)
	let refresh = inflightRefreshes.get(key)
	if (!refresh) {
		refresh = (async () => {
			try {
				return await refreshCatalog(db, await fetch(), now)
			} catch (error) {
				console.error('catalog refresh failed', error)
				return 0
			} finally {
				inflightRefreshes.delete(key)
			}
		})()
		inflightRefreshes.set(key, refresh)
	}
	if (fetchedAt !== null && background) background(refresh)
	else await refresh
}

type ModelCatalogSelect = typeof modelCatalog.$inferSelect

const VERSION_SEGMENT_RE = /(\d+)|(\D+)/g
const DIGITS_ONLY_RE = /^\d+$/

interface ModelSortEntry {
	id: string
	deprecationDate: string | null
}

/**
 * Compares two catalog models so newer versions of the same model family come first.
 * Active models sort before models with an upcoming deprecation date; within each group,
 * non-numeric segments sort ascending (grouping providers/families together) and numeric
 * segments sort descending (so e.g. `aura-2` precedes `aura-1`, `v4.1-flash-1214` precedes
 * `v4.1-flash-1017`, and `aura-10` precedes `aura-2`).
 */
export function compareModelsNewestFirst(a: ModelSortEntry, b: ModelSortEntry): number {
	const aDeprecated = a.deprecationDate !== null
	const bDeprecated = b.deprecationDate !== null
	if (aDeprecated !== bDeprecated) return aDeprecated ? 1 : -1

	const aParts = a.id.match(VERSION_SEGMENT_RE) ?? []
	const bParts = b.id.match(VERSION_SEGMENT_RE) ?? []
	const len = Math.min(aParts.length, bParts.length)
	for (let i = 0; i < len; i++) {
		const ap = aParts[i]
		const bp = bParts[i]
		if (ap === bp) continue
		const aNum = DIGITS_ONLY_RE.test(ap) ? Number(ap) : null
		const bNum = DIGITS_ONLY_RE.test(bp) ? Number(bp) : null
		if (aNum !== null && bNum !== null) {
			if (aNum !== bNum) return bNum - aNum
			return bp.localeCompare(ap)
		}
		return ap.localeCompare(bp)
	}
	return aParts.length - bParts.length
}

/**
 * Loads offered `chat`, `tts`, and `stt` models in a single D1 query instead of three separate
 * table scans, applying the same pricing, deprecation, and chat function-calling filters as `offeredModels`.
 */
export async function offeredModelsByKind(
	db: Db,
	now: Date = new Date(),
): Promise<{ chat: ModelCatalogSelect[]; tts: ModelCatalogSelect[]; stt: ModelCatalogSelect[] }> {
	const today = now.toISOString().slice(0, 10)
	const rows = await db
		.select()
		.from(modelCatalog)
		.where(
			and(
				isNotNull(modelCatalog.price),
				or(isNull(modelCatalog.deprecationDate), gte(modelCatalog.deprecationDate, today)),
				or(ne(modelCatalog.kind, 'chat'), eq(modelCatalog.functionCalling, true)),
			),
		)
	const chat: ModelCatalogSelect[] = []
	const tts: ModelCatalogSelect[] = []
	const stt: ModelCatalogSelect[] = []
	for (const row of rows) {
		if (row.kind === 'chat') chat.push(row)
		else if (row.kind === 'tts') tts.push(row)
		else if (row.kind === 'stt') stt.push(row)
	}
	chat.sort(compareModelsNewestFirst)
	tts.sort(compareModelsNewestFirst)
	stt.sort(compareModelsNewestFirst)
	return { chat, tts, stt }
}

/**
 * Models of `kind` eligible to be offered: priced, not past their deprecation date,
 * and (for chat) supporting function calling.
 */
export async function offeredModels(db: Db, kind: ModelKind, now: Date = new Date()) {
	const today = now.toISOString().slice(0, 10)
	const conditions = [
		eq(modelCatalog.kind, kind),
		isNotNull(modelCatalog.price),
		or(isNull(modelCatalog.deprecationDate), gte(modelCatalog.deprecationDate, today)),
	]
	if (kind === 'chat') {
		conditions.push(eq(modelCatalog.functionCalling, true))
	}
	const rows = await db
		.select()
		.from(modelCatalog)
		.where(and(...conditions))
	return rows.sort(compareModelsNewestFirst)
}

const WORKERS_AI_PREFIX_RE = /^@(?:cf|hf)\//
// Matches the non-Workers-AI branch of `MODEL_ID_PATTERN` in `@hare/definition`:
// `<provider>/<model>` (up to 4 `/` segments, excluding `dynamic/*`).
const CUSTOM_MODEL_ID_RE =
	/^(?!dynamic\/)[A-Za-z0-9][\w.-]*(?:\/(?:@(?:cf|hf)\/)?[A-Za-z0-9][\w.:@-]*){1,4}$/

/**
 * Validates a definition's voice settings against the live catalog and the TTS
 * model's supported speakers (kit `ttsSpeakers`). Workers AI (`@cf/*`, `@hf/*`)
 * models must be offered in the catalog and use a supported speaker; custom/BYOK
 * `<provider>/<model>` IDs are allowed with any non-empty speaker string.
 * Returns an error message, or null when valid.
 */
export async function validateVoiceConfig(options: {
	db: Db
	sttModel: string
	ttsModel: string
	ttsSpeaker: string
	now?: Date
}): Promise<string | null> {
	const { db, sttModel, ttsModel, ttsSpeaker, now = new Date() } = options
	const sttIsWorkersAi = WORKERS_AI_PREFIX_RE.test(sttModel)
	const ttsIsWorkersAi = WORKERS_AI_PREFIX_RE.test(ttsModel)

	// Fail fast on malformed custom model IDs before querying D1.
	if (!sttIsWorkersAi && !CUSTOM_MODEL_ID_RE.test(sttModel)) {
		return `STT model ${sttModel} is not offered.`
	}
	if (!ttsIsWorkersAi && !CUSTOM_MODEL_ID_RE.test(ttsModel)) {
		return `TTS model ${ttsModel} is not offered.`
	}

	const neededIds: string[] = []
	if (sttIsWorkersAi) neededIds.push(sttModel)
	if (ttsIsWorkersAi && (!sttIsWorkersAi || ttsModel !== sttModel)) neededIds.push(ttsModel)

	if (neededIds.length > 0) {
		const today = now.toISOString().slice(0, 10)
		const idFilter =
			neededIds.length === 1
				? eq(modelCatalog.id, neededIds[0])
				: inArray(modelCatalog.id, neededIds)
		const offered = await db
			.select({ id: modelCatalog.id, kind: modelCatalog.kind })
			.from(modelCatalog)
			.where(
				and(
					idFilter,
					isNotNull(modelCatalog.price),
					or(isNull(modelCatalog.deprecationDate), gte(modelCatalog.deprecationDate, today)),
				),
			)

		if (sttIsWorkersAi && !offered.some((m) => m.kind === 'stt' && m.id === sttModel)) {
			return `STT model ${sttModel} is not offered.`
		}
		if (ttsIsWorkersAi && !offered.some((m) => m.kind === 'tts' && m.id === ttsModel)) {
			return `TTS model ${ttsModel} is not offered.`
		}
	}

	const speakers = ttsSpeakers(ttsModel)
	if (ttsIsWorkersAi) {
		if (!speakers.includes(ttsSpeaker)) {
			return `Speaker ${ttsSpeaker} is not supported for TTS model ${ttsModel}.`
		}
	} else if (
		speakers.length > 0 ? !speakers.includes(ttsSpeaker) : ttsSpeaker.trim().length === 0
	) {
		return `Speaker ${ttsSpeaker} is not supported for TTS model ${ttsModel}.`
	}
	return null
}
