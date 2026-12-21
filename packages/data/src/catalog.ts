import { type FetchedCatalog, ttsSpeakers } from '@hare/kit'
import { and, asc, eq, gte, isNotNull, isNull, lt, or } from 'drizzle-orm'
import type { Db } from './index'
import { modelCatalog, type modelKinds } from './schema'

export type ModelKind = (typeof modelKinds)[number]
type CatalogRow = typeof modelCatalog.$inferInsert

/** USD to integer micro-USD. toPrecision(15) drops float noise (0.0077 * 1e6 = 7699.999…) before rounding. */
export function toMicroUsd(usd: number): number {
	if (!Number.isFinite(usd)) throw new RangeError(`Expected a finite USD amount, got ${usd}`)
	return Math.round(Number((usd * 1_000_000).toPrecision(15))) || 0
}

function toRows(fetched: FetchedCatalog, fetchedAt: Date): CatalogRow[] {
	const chat: CatalogRow[] = fetched.models.map((m) => ({
		id: m.id,
		kind: 'chat',
		source: 'workers-ai',
		label: m.label,
		price: m.price
			? {
					input: toMicroUsd(m.price.input),
					cachedInput: toMicroUsd(m.price.cachedInput),
					output: toMicroUsd(m.price.output),
				}
			: null,
		contextWindow: m.contextWindow,
		functionCalling: m.functionCalling,
		efforts: [...m.efforts],
		voices: null,
		deprecationDate: m.deprecationDate,
		fetchedAt,
	}))
	const voice = (kind: 'tts' | 'stt', list: FetchedCatalog['tts']): CatalogRow[] =>
		list.map((m) => {
			const speakers = kind === 'tts' ? ttsSpeakers(m.id) : []
			return {
				id: m.id,
				kind,
				source: 'workers-ai',
				label: m.label,
				price: m.price ? { [m.price.unit]: toMicroUsd(m.price.usd) } : null,
				contextWindow: null,
				functionCalling: false,
				efforts: null,
				voices: speakers.length > 0 ? [...speakers] : null,
				deprecationDate: null,
				fetchedAt,
			}
		})
	return [...chat, ...voice('tts', fetched.tts), ...voice('stt', fetched.stt)]
}

/**
 * Upsert every chat, TTS and STT model from a `fetchCatalog` result in one D1 batch.
 * Workers AI rows the fetch no longer lists are removed in the same batch.
 * If `fetched` is missing or contains no models, nothing is written so the last good catalog stays.
 */
export async function refreshCatalog(
	db: Db,
	fetched: FetchedCatalog | null | undefined,
	now: Date = new Date(),
): Promise<number> {
	if (!fetched) return 0
	const rows = toRows(fetched, now)
	if (rows.length === 0) return 0
	const stmts = rows.map((row) =>
		db
			.insert(modelCatalog)
			.values(row)
			.onConflictDoUpdate({
				target: modelCatalog.id,
				set: {
					kind: row.kind,
					source: row.source,
					label: row.label,
					price: row.price,
					contextWindow: row.contextWindow,
					functionCalling: row.functionCalling,
					efforts: row.efforts,
					voices: row.voices,
					deprecationDate: row.deprecationDate,
					fetchedAt: row.fetchedAt,
				},
			}),
	)
	const prune = db
		.delete(modelCatalog)
		.where(and(eq(modelCatalog.source, 'workers-ai'), lt(modelCatalog.fetchedAt, now)))
	// Upserts stamp fetchedAt = now first, so the prune only hits rows this fetch did not list.
	const [first, ...rest] = stmts
	await db.batch([first!, ...rest, prune])
	return rows.length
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
	return db
		.select()
		.from(modelCatalog)
		.where(and(...conditions))
		.orderBy(asc(modelCatalog.id))
}
