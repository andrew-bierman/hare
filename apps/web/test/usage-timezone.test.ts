// An owner's explicit spend-day timezone, UTC included, against the browser timezone the Usage page sends.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { treaty } from '@elysiajs/eden'
import type { Api } from '@hare/core'
import { createDb } from '@hare/data'
import { modelCatalog } from '@hare/data/schema'
import { beforeAll, describe, expect, it } from 'vitest'
import { EDEN_TREATY_OPTIONS, unwrap } from '../src/lib/api-client'
import { getApi } from '../src/lib/api.server'
import { requireMember } from '../src/lib/auth-guards'
import { auth, signUp } from './helpers'

const MODEL = '@cf/test/priced-tools'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
	await createDb(env.DB)
		.insert(modelCatalog)
		.values({
			id: MODEL,
			kind: 'chat',
			source: 'workers-ai',
			label: 'Priced',
			price: { input: 100_000, cachedInput: 10_000, output: 300_000 },
			functionCalling: true,
			fetchedAt: new Date(),
		})
})

async function usageApi(email: string) {
	const { headers } = await signUp(email)
	const { organizationId } = await requireMember({ auth, headers })
	const v1 = treaty<Api>(getApi() as unknown as Api, {
		...EDEN_TREATY_OPTIONS,
		headers: { cookie: headers.get('cookie') ?? '', origin: 'https://hare.test' },
	}).api.v1
	// Wrapped: an Eden client is a proxy with a `then`, so returning it bare would be awaited.
	const org = v1.orgs({ orgId: organizationId })
	return { agents: org.agents, usage: org.usage }
}

describe('spend-day timezone', () => {
	it('should keep UTC once an owner chooses it, whatever timezone the browser reports', async () => {
		const { agents, usage } = await usageApi('tz-explicit-utc@example.com')
		const load = async () =>
			unwrap(await usage.get({ query: { detectedTimezone: 'America/New_York' } })).timezone

		expect(await load()).toBe('America/New_York')
		expect(unwrap(await usage.timezone.patch({ timezone: 'UTC' })).timezone).toBe('UTC')
		expect(await load()).toBe('UTC')
		expect(unwrap(await usage.daily.get({ query: {} })).timeZone).toBe('UTC')

		// An agent's daily cap hint names the same timezone.
		const { id } = unwrap(
			await agents.post({ name: 'Capped', templateId: 'assistant', modelId: MODEL }),
		)
		expect(unwrap(await agents({ agentId: id }).settings.get()).orgTimezone).toBe('UTC')
	})
})
