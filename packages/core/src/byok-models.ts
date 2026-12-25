import { type Db, listOrgProviderKeys } from '@hare/data'
import { byokModelOptions } from '@hare/definition'
import { z } from 'zod'

/** A model that runs on the organization's own provider key; `hasKey` false means it still needs one. */
export const ByokModelOptionOutput = z.object({
	id: z.string(),
	label: z.string(),
	provider: z.string(),
	hasKey: z.boolean(),
	speakers: z.array(z.string()),
})

/** Active BYOK providers configured for an organization. */
export async function activeByokProvidersForOrg(
	db: Db,
	organizationId: string,
): Promise<Set<string>> {
	const keys = await listOrgProviderKeys(db, { organizationId })
	return new Set(keys.filter((k) => k.status === 'active').map((k) => k.provider))
}

/** Every kind's suggested BYOK models. They carry no price: the provider bills the organization directly. */
export function byokOptions(activeProviders: ReadonlySet<string>) {
	return {
		chat: byokModelOptions({ kind: 'chat', activeProviders }),
		tts: byokModelOptions({ kind: 'tts', activeProviders }),
		stt: byokModelOptions({ kind: 'stt', activeProviders }),
	}
}
