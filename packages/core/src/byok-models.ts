import { type Db, listOrgProviderKeys } from '@hare/data'
import { byokProviderOf, GEMINI_LIVE_STT_KEY_NEEDED, isModelId } from '@hare/definition'
import { GEMINI_LIVE_STT_MODEL_ID, labelFor } from '@hare/kit/browser'

/** Active BYOK providers configured for an organization. */
export async function activeByokProvidersForOrg(
	db: Db,
	organizationId: string,
): Promise<Set<string>> {
	const keys = await listOrgProviderKeys(db, { organizationId })
	return new Set(keys.filter((k) => k.status === 'active').map((k) => k.provider))
}

/**
 * Whether `modelId` is a valid custom model ID (absent from `model_catalog`) backed by an
 * active BYOK provider key in `activeProviders`.
 */
export function isByokCustomModelAllowed(
	modelId: string,
	activeProviders: ReadonlySet<string>,
): boolean {
	if (!isModelId(modelId)) return false
	const provider = byokProviderOf(modelId)
	return provider !== null && activeProviders.has(provider)
}

/**
 * Speech-to-text models offered on top of `model_catalog` to an organization with these active BYOK
 * providers. The provider bills the organization directly, so there is no Hare price to list.
 */
export function byokSttModels(activeProviders: ReadonlySet<string>) {
	if (!activeProviders.has('google')) return []
	return [
		{
			id: GEMINI_LIVE_STT_MODEL_ID,
			label: labelFor(GEMINI_LIVE_STT_MODEL_ID),
			price: {},
			speakers: [],
		},
	]
}

/**
 * Why an organization cannot use a speech-to-text model, or null when it can. Reads the organization's
 * keys only for a model that needs one.
 */
export async function sttModelProblem(options: {
	db: Db
	organizationId: string
	modelId: string
	offered: readonly { id: string }[]
}): Promise<string | null> {
	const { db, organizationId, modelId, offered } = options
	if (offered.some((m) => m.id === modelId)) return null
	if (modelId !== GEMINI_LIVE_STT_MODEL_ID) return 'That speech-to-text model is not offered.'
	const byok = byokSttModels(await activeByokProvidersForOrg(db, organizationId))
	return byok.some((m) => m.id === modelId) ? null : `${GEMINI_LIVE_STT_KEY_NEEDED}.`
}
