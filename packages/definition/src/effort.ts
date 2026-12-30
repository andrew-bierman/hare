import { type CatalogModel, defaultEffort, REASONING_EFFORTS } from '@hare/kit/browser'
import { type EffortSetting, PROVIDER_DEFAULT } from './schema'

/** Maximum reasoning effort sent to a fallback leg so it can answer within `requestTimeoutMs`. */
export const MAX_FALLBACK_EFFORT = 'medium' as const
const MAX_FALLBACK_INDEX = REASONING_EFFORTS.indexOf(MAX_FALLBACK_EFFORT)

/** How "the provider's own default" reads in a settings screen (L1). */
export const PROVIDER_DEFAULT_TEXT = "Provider default (hare can't set this)"

/** How a reasoning effort reads in a settings screen; `provider-default` is never shown as "off" (L1). */
export function effortLabel(effort: string): string {
	if (effort === PROVIDER_DEFAULT) return PROVIDER_DEFAULT_TEXT
	if (effort === 'none') return 'Off'
	return effort.charAt(0).toUpperCase() + effort.slice(1)
}

/**
 * The effort a turn actually sends, for the request and for the settings UI (L1). For a model whose catalog row
 * lists efforts, that is the chosen level while the model takes it, else the model's lowest level other than
 * "none" (Tern's default), so such a model always gets an explicit level (L2). For a model with no listed efforts,
 * or one the catalog doesn't know, it is `provider-default`: nothing is sent and the UI says so. It returns "none"
 * only when "none" was chosen and the model takes it.
 */
export function effectiveEffort(
	def: { model: { id: string; reasoningEffort: EffortSetting } },
	catalog: Iterable<Pick<CatalogModel, 'id' | 'efforts'>>,
): EffortSetting {
	let efforts: readonly CatalogModel['efforts'][number][] = []
	for (const row of catalog) {
		if (row.id === def.model.id) {
			efforts = row.efforts
			break
		}
	}
	const chosen = def.model.reasoningEffort
	if (chosen !== PROVIDER_DEFAULT && efforts.includes(chosen)) return chosen
	const fallback = defaultEffort({ efforts: [...efforts] })
	return fallback && fallback !== 'none' ? fallback : PROVIDER_DEFAULT
}

/**
 * The effort a compaction summary is sent: reasoning off where the model takes "none", else its lowest
 * listed level, and `provider-default` for a model that lists none. A summary is written under a small
 * output cap (512 tokens at the least) that the agent's own effort setting has nothing to do with, and a
 * provider that counts reasoning against that cap can spend all of it before any summary text is written.
 */
export function summaryEffort(model: { id: string; efforts: readonly string[] }): EffortSetting {
	const efforts = REASONING_EFFORTS.filter((effort) => model.efforts.includes(effort))
	return effectiveEffort({ model: { id: model.id, reasoningEffort: 'none' } }, [
		{ id: model.id, efforts },
	])
}

/**
 * The effort sent to a fallback leg: caps chosen levels above `medium` (`high`, `xhigh`, `max`) to
 * `medium` (or the fallback model's default effort if it does not list `medium`) so a timed-out
 * primary does not force slow max reasoning onto the fallback. No cap applies when `fallbackId === id`.
 */
export function effectiveFallbackEffort(
	def: { model: { id: string; fallbackId: string; reasoningEffort: EffortSetting } },
	catalog: Iterable<Pick<CatalogModel, 'id' | 'efforts'>>,
): EffortSetting {
	const chosen = def.model.reasoningEffort
	const capped =
		def.model.fallbackId !== def.model.id &&
		chosen !== PROVIDER_DEFAULT &&
		REASONING_EFFORTS.indexOf(chosen) > MAX_FALLBACK_INDEX
			? MAX_FALLBACK_EFFORT
			: chosen
	return effectiveEffort({ model: { id: def.model.fallbackId, reasoningEffort: capped } }, catalog)
}
