import { type Db, listOrgProviderKeys } from '@hare/data'
import { byokModelOptions, type ByokProviders, byokProvidersOf } from '@hare/definition'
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
export async function byokProvidersForOrg(db: Db, organizationId: string): Promise<ByokProviders> {
	return byokProvidersOf(await listOrgProviderKeys(db, { organizationId }))
}

/** Every kind's suggested BYOK models. They carry no price: the provider bills the organization directly. */
export function byokOptions(activeProviders: ReadonlySet<string>) {
	return {
		chat: byokModelOptions({ kind: 'chat', activeProviders }),
		tts: byokModelOptions({ kind: 'tts', activeProviders }),
		stt: byokModelOptions({ kind: 'stt', activeProviders }),
		live: byokModelOptions({ kind: 'live', activeProviders }),
	}
}
