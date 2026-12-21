import { type CatalogModel, defaultEffort } from '@hare/kit/browser'
import { type EffortSetting, PROVIDER_DEFAULT } from './schema'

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
