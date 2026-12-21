import { type EffortSetting, PROVIDER_DEFAULT, type ReasoningEffort } from './schema'

/** What the effort logic needs from a chat model's catalog row. */
export interface EffortCatalogEntry {
	id: string
	/** Efforts the model takes, lowest first. Empty when it takes none, or when the catalog doesn't know. */
	efforts: readonly ReasoningEffort[]
	/** The model rejects requests without an effort. */
	effortMandatory?: boolean
}

/**
 * The effort a turn actually sends, for the request and for the settings UI (L1): the chosen level while the
 * model takes it; for a model that must get one, its lowest level other than "none"; otherwise
 * `provider-default`, meaning none is sent. It never returns "none" unless "none" was chosen and the model takes it.
 */
export function effectiveEffort(
	def: { model: { id: string; reasoningEffort: EffortSetting } },
	catalog: Iterable<EffortCatalogEntry>,
): EffortSetting {
	let entry: EffortCatalogEntry | undefined
	for (const row of catalog) {
		if (row.id === def.model.id) {
			entry = row
			break
		}
	}
	if (!entry || entry.efforts.length === 0) return PROVIDER_DEFAULT
	const chosen = def.model.reasoningEffort
	if (chosen !== PROVIDER_DEFAULT && entry.efforts.includes(chosen)) return chosen
	if (!entry.effortMandatory) return PROVIDER_DEFAULT
	return entry.efforts.find((effort) => effort !== 'none') ?? PROVIDER_DEFAULT
}
