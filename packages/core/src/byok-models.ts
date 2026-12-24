import { type Db, listOrgProviderKeys } from '@hare/data'
import { byokProviderOf, isModelId } from '@hare/definition'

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
