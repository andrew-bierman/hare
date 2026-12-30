import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import {
	addOrgProviderKey,
	ByokKeyError,
	type ByokKeyUnderTest,
	charge,
	createDb,
	deleteOrgProviderKey,
	evaluateSpendGate,
	getOrgProviderKey,
	getOrgProviderKeyForRequest,
	getOrgProviderKeysForRequest,
	grant,
	listOrgProviderKeys,
	resolveByokKey,
	revokeOrgProviderKey,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '../src'
import { organization } from '../src/auth-schema'
import { agents, ledgerEntries, orgBilling, orgProviderKeys } from '../src/schema'

const db = createDb(env.DB)

function makeKek(): string {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	let binary = ''
	for (const b of bytes) binary += String.fromCharCode(b)
	return btoa(binary)
}

const KEK = makeKek()
const OTHER_KEK = makeKek()
const SECRET = 'sk-ant-test-plaintext-1234abcd'
const ROTATED = 'sk-ant-rotated-9876efgh'

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS)
})

async function newOrg() {
	const orgId = `org-${crypto.randomUUID()}`
	await db.insert(organization).values({ id: orgId, name: 'O', slug: orgId, createdAt: new Date() })
	return orgId
}

const rowsFor = (orgId: string) =>
	db.select().from(orgProviderKeys).where(eq(orgProviderKeys.organizationId, orgId))

describe('org_provider_keys', () => {
	it('adds a key envelope-encrypted: no plaintext in D1, masked metadata only', async () => {
		const orgId = await newOrg()
		const meta = await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: SECRET,
			kek: KEK,
		})
		expect(meta).toMatchObject({
			organizationId: orgId,
			provider: 'anthropic',
			last4: 'abcd',
			gatewayId: null,
			baseUrl: null,
			status: 'active',
			verifiedAt: null,
			rotatedAt: null,
		})
		expect(Object.keys(meta).sort()).not.toContain('ciphertext')
		expect(JSON.stringify(meta)).not.toContain(SECRET)
		const [row] = await rowsFor(orgId)
		expect(row!.ciphertext).not.toContain(SECRET)
		expect(row!.iv).toBeTruthy()
		expect(row!.last4).toBe('abcd')
		// A different KEK cannot decrypt it.
		await expect(
			resolveByokKey(db, { organizationId: orgId, provider: 'anthropic', kek: OTHER_KEK }),
		).rejects.toMatchObject({ code: 'invalid' })
		expect(
			await getOrgProviderKeyForRequest(db, {
				organizationId: orgId,
				provider: 'anthropic',
				kek: KEK,
			}),
		).toEqual({ status: 'ok', apiKey: SECRET, gatewayToken: null, gatewayId: null, baseUrl: null })
	})

	it('stores a gateway token beside a provider key or on its own, and replaces both on rotate', async () => {
		const orgId = await newOrg()
		const target = { organizationId: orgId, provider: 'cfgateway', kek: KEK }
		const baseUrl = 'https://gateway.ai.cloudflare.com/v1/acct/gw/compat'
		const token = 'cf-gateway-token-7777'
		const both = await addOrgProviderKey(db, {
			...target,
			plaintext: SECRET,
			gatewayToken: token,
			baseUrl,
		})
		expect(both.last4).toBe('abcd')
		expect(JSON.stringify(both)).not.toContain(token)
		expect(JSON.stringify(await rowsFor(orgId))).not.toContain(token)
		expect(await getOrgProviderKeyForRequest(db, target)).toMatchObject({
			status: 'ok',
			apiKey: SECRET,
			gatewayToken: token,
		})

		const tokenOnly = await rotateOrgProviderKey(db, {
			...target,
			plaintext: null,
			gatewayToken: token,
		})
		expect(tokenOnly.last4).toBe('7777')
		expect(await getOrgProviderKeyForRequest(db, target)).toMatchObject({
			apiKey: null,
			gatewayToken: token,
			baseUrl,
		})
		const seen: unknown[] = []
		await testOrgProviderKey(db, {
			...target,
			validate: (key) => {
				seen.push(key)
				return { status: 'valid' }
			},
		})
		expect(seen).toEqual([{ apiKey: null, gatewayToken: token, baseUrl, gatewayId: null }])
		await expect(
			addOrgProviderKey(db, { ...target, plaintext: null, gatewayToken: ' ' }),
		).rejects.toThrow(/must not be empty/)
	})

	it('stores and updates optional gatewayId and baseUrl across add, list, rotate, and request resolution', async () => {
		const orgId = await newOrg()
		const created = await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'minimax',
			plaintext: SECRET,
			kek: KEK,
			gatewayId: ' tern ',
			baseUrl: ' https://api.minimax.io/v1 ',
		})
		expect(created).toMatchObject({
			provider: 'minimax',
			gatewayId: 'tern',
			baseUrl: 'https://api.minimax.io/v1',
		})
		expect(
			await getOrgProviderKeyForRequest(db, {
				organizationId: orgId,
				provider: 'minimax',
				kek: KEK,
			}),
		).toEqual({
			status: 'ok',
			apiKey: SECRET,
			gatewayToken: null,
			gatewayId: 'tern',
			baseUrl: 'https://api.minimax.io/v1',
		})
		const rotated = await rotateOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'minimax',
			plaintext: ROTATED,
			kek: KEK,
			gatewayId: 'hare',
			baseUrl: null,
		})
		expect(rotated).toMatchObject({
			provider: 'minimax',
			last4: 'efgh',
			gatewayId: 'hare',
			baseUrl: null,
		})
	})

	it('binds ciphertext to org+provider: a row copied to another org fails to decrypt', async () => {
		const a = await newOrg()
		const b = await newOrg()
		await addOrgProviderKey(db, {
			organizationId: a,
			provider: 'openai',
			plaintext: 'sk-proj-aaaa1111',
			kek: KEK,
		})
		const [row] = await rowsFor(a)
		await db.insert(orgProviderKeys).values({
			id: crypto.randomUUID(),
			organizationId: b,
			provider: 'openai',
			ciphertext: row!.ciphertext,
			iv: row!.iv,
			last4: row!.last4,
		})
		expect(
			await getOrgProviderKeyForRequest(db, { organizationId: b, provider: 'openai', kek: KEK }),
		).toEqual({ status: 'invalid' })
	})

	it('lists and gets masked metadata, one row per org+provider', async () => {
		const orgId = await newOrg()
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: SECRET,
			kek: KEK,
		})
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'google',
			plaintext: 'AIza-test-9999zzzz',
			kek: KEK,
		})
		const list = await listOrgProviderKeys(db, { organizationId: orgId })
		expect(list.map((k) => k.provider).sort()).toEqual(['anthropic', 'google'])
		expect(JSON.stringify(list)).not.toContain(SECRET)
		expect(
			await getOrgProviderKey(db, { organizationId: orgId, provider: 'anthropic' }),
		).toMatchObject({ last4: 'abcd', status: 'active' })
		expect(await getOrgProviderKey(db, { organizationId: orgId, provider: 'openai' })).toBeNull()
		// Re-adding replaces, never duplicates.
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: 'sk-ant-replaced-5555wxyz',
			kek: KEK,
		})
		expect(await rowsFor(orgId)).toHaveLength(2)
		expect(
			await resolveByokKey(db, { organizationId: orgId, provider: 'anthropic', kek: KEK }),
		).toBe('sk-ant-replaced-5555wxyz')
	})

	it('tests a stored key against the provider without persisting plaintext', async () => {
		const orgId = await newOrg()
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: SECRET,
			kek: KEK,
			gatewayId: 'tern',
			baseUrl: 'https://openrouter.ai/api/v1',
		})
		const seen: ByokKeyUnderTest[] = []
		const ok = await testOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			kek: KEK,
			validate: (key) => {
				seen.push(key)
				return { status: key.apiKey === SECRET ? 'valid' : 'invalid' }
			},
		})
		expect(ok).toEqual({ ok: true })
		// The check is handed the key and where it is used: the saved base URL and gateway.
		expect(seen).toEqual([
			{
				apiKey: SECRET,
				gatewayToken: null,
				baseUrl: 'https://openrouter.ai/api/v1',
				gatewayId: 'tern',
			},
		])
		const verifiedAt = async () =>
			(await getOrgProviderKey(db, { organizationId: orgId, provider: 'anthropic' }))?.verifiedAt
		expect(await verifiedAt()).not.toBeNull()

		// An unreachable provider says nothing about the key, so a verified key stays verified.
		const down = await testOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			kek: KEK,
			validate: () => ({ status: 'unreachable', detail: 'openrouter.ai did not answer.' }),
		})
		expect(down).toEqual({
			ok: false,
			reason: 'unreachable',
			detail: 'openrouter.ai did not answer.',
		})
		expect(await verifiedAt()).not.toBeNull()
		const threw = await testOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			kek: KEK,
			validate: () => {
				throw new Error('boom')
			},
		})
		expect(threw).toEqual({ ok: false, reason: 'unreachable' })
		expect(await verifiedAt()).not.toBeNull()

		const bad = await testOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			kek: KEK,
			validate: () => ({ status: 'invalid', detail: 'refused (HTTP 401).' }),
		})
		expect(bad).toEqual({ ok: false, reason: 'invalid', detail: 'refused (HTTP 401).' })
		expect(await verifiedAt()).toBeNull()
		expect(JSON.stringify([ok, down, threw, bad])).not.toContain(SECRET)
		expect(
			await testOrgProviderKey(db, {
				organizationId: orgId,
				provider: 'openai',
				kek: KEK,
				validate: () => ({ status: 'valid' }),
			}),
		).toEqual({ ok: false, reason: 'missing' })
	})

	it('rotates, revokes (fail-closed), and deletes', async () => {
		const orgId = await newOrg()
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: SECRET,
			kek: KEK,
		})
		const rotated = await rotateOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: ROTATED,
			kek: KEK,
		})
		expect(rotated).toMatchObject({ last4: 'efgh', status: 'active', verifiedAt: null })
		expect(rotated.rotatedAt).not.toBeNull()
		expect(
			await resolveByokKey(db, { organizationId: orgId, provider: 'anthropic', kek: KEK }),
		).toBe(ROTATED)
		expect(await rowsFor(orgId)).toHaveLength(1)

		expect(await revokeOrgProviderKey(db, { organizationId: orgId, provider: 'anthropic' })).toBe(
			true,
		)
		expect(
			await getOrgProviderKeyForRequest(db, {
				organizationId: orgId,
				provider: 'anthropic',
				kek: KEK,
			}),
		).toEqual({ status: 'revoked' })
		await expect(
			resolveByokKey(db, { organizationId: orgId, provider: 'anthropic', kek: KEK }),
		).rejects.toBeInstanceOf(ByokKeyError)
		await expect(
			resolveByokKey(db, { organizationId: orgId, provider: 'anthropic', kek: KEK }),
		).rejects.toMatchObject({ code: 'revoked' })

		expect(await deleteOrgProviderKey(db, { organizationId: orgId, provider: 'anthropic' })).toBe(
			true,
		)
		expect(await deleteOrgProviderKey(db, { organizationId: orgId, provider: 'anthropic' })).toBe(
			false,
		)
		expect(
			await getOrgProviderKeyForRequest(db, {
				organizationId: orgId,
				provider: 'anthropic',
				kek: KEK,
			}),
		).toEqual({ status: 'missing' })
		await expect(
			rotateOrgProviderKey(db, {
				organizationId: orgId,
				provider: 'anthropic',
				plaintext: SECRET,
				kek: KEK,
			}),
		).rejects.toThrow('No BYOK key')
	})

	it('cascades deletes from organizations', async () => {
		const orgId = await newOrg()
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: SECRET,
			kek: KEK,
		})
		expect(await rowsFor(orgId)).toHaveLength(1)
		await db.delete(organization).where(eq(organization.id, orgId))
		expect(await rowsFor(orgId)).toHaveLength(0)
	})
})

describe('unlimited providers and gateways', () => {
	it('keeps any number of providers per org, each with its own key and endpoint', async () => {
		const orgId = await newOrg()
		const names = [
			'anthropic',
			'openai',
			'openai-eu',
			'openrouter',
			'litellm',
			'acme.proxy_1',
			...Array.from({ length: 30 }, (_, i) => `cfgateway-${i + 1}`),
		]
		for (const [i, provider] of names.entries()) {
			await addOrgProviderKey(db, {
				organizationId: orgId,
				provider,
				plaintext: `sk-key-number-${i}-abcd`,
				kek: KEK,
				baseUrl: `https://gw-${i}.example.com/v1`,
			})
		}
		const listed = await listOrgProviderKeys(db, { organizationId: orgId })
		expect(listed.map((k) => k.provider).sort()).toEqual([...names].sort())
		for (const [i, provider] of names.entries()) {
			expect(
				await getOrgProviderKeyForRequest(db, { organizationId: orgId, provider, kek: KEK }),
				provider,
			).toEqual({
				status: 'ok',
				apiKey: `sk-key-number-${i}-abcd`,
				gatewayToken: null,
				gatewayId: null,
				baseUrl: `https://gw-${i}.example.com/v1`,
			})
		}
		// Deleting one leaves the rest.
		await deleteOrgProviderKey(db, { organizationId: orgId, provider: 'cfgateway-7' })
		expect(await listOrgProviderKeys(db, { organizationId: orgId })).toHaveLength(names.length - 1)
	})
})

describe('BYOK usage is recorded, never billed', () => {
	it('posts a zero entry with credential=byok and leaves the balance alone', async () => {
		const orgId = await newOrg()
		await grant(db, { orgId, ref: `grant:${crypto.randomUUID()}`, microUsd: 100_000 })
		const ref = `${orgId}:t1:0:byok_fee`
		const entry = {
			orgId,
			ref,
			chargeMicroUsd: 0,
			baseMicroUsd: 0,
			meter: 'byok_fee' as const,
			credential: 'byok' as const,
			model: 'openrouter/anthropic/claude-sonnet-4',
		}
		expect(await charge(db, entry)).toBe(true)
		const [row] = await db.select().from(ledgerEntries).where(eq(ledgerEntries.ref, ref))
		expect(row).toMatchObject({
			kind: 'charge',
			meter: 'byok_fee',
			credential: 'byok',
			baseMicroUsd: 0,
		})
		expect(Math.abs(row.microUsd)).toBe(0)
		const [billing] = await db.select().from(orgBilling).where(eq(orgBilling.organizationId, orgId))
		expect(billing.balanceMicroUsd).toBe(100_000)
		// Replay is a no-op.
		expect(await charge(db, entry)).toBe(false)
	})

	it('refuses to bill, or to book a base cost for, usage on an org’s own key', async () => {
		const orgId = await newOrg()
		const entry = {
			orgId,
			meter: 'byok_fee' as const,
			credential: 'byok' as const,
		}
		await expect(
			charge(db, { ...entry, ref: `${orgId}:a`, chargeMicroUsd: 1, baseMicroUsd: 0 }),
		).rejects.toThrow(/never billed/)
		await expect(
			charge(db, { ...entry, ref: `${orgId}:b`, chargeMicroUsd: 0, baseMicroUsd: 500 }),
		).rejects.toThrow(/never billed/)
		expect(
			await db.select().from(ledgerEntries).where(eq(ledgerEntries.organizationId, orgId)),
		).toHaveLength(0)
	})

	it('lets an unbilled turn past the balance and both caps, but not past a suspension', async () => {
		const orgId = await newOrg()
		const agentId = `agent-${crypto.randomUUID()}`
		await db.insert(orgBilling).values({ organizationId: orgId, dailyCapMicroUsd: 0 })
		await db
			.insert(agents)
			.values({ id: agentId, organizationId: orgId, name: 'A', templateId: 'assistant' })
		const gate = (unbilled: boolean) =>
			evaluateSpendGate(db, { orgId, agentId, agentCapMicroUsd: 0, unbilled })
		// No balance, org cap 0, agent cap 0.
		expect(await gate(false)).toMatchObject({ action: 'refuse', refusal: { code: 'no_balance' } })
		expect(await gate(true)).toEqual({ action: 'allow', downgraded: false })
		await db.update(agents).set({ status: 'suspended' }).where(eq(agents.id, agentId))
		expect(await gate(true)).toMatchObject({
			action: 'refuse',
			refusal: { code: 'agent_suspended' },
		})
		await db.update(agents).set({ status: 'active' }).where(eq(agents.id, agentId))
		await db
			.update(orgBilling)
			.set({ status: 'suspended' })
			.where(eq(orgBilling.organizationId, orgId))
		expect(await gate(true)).toMatchObject({ action: 'refuse', refusal: { code: 'org_suspended' } })
	})

	it('batch-resolves active, revoked, missing, and invalid provider keys via getOrgProviderKeysForRequest', async () => {
		const orgId = await newOrg()
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'anthropic',
			plaintext: SECRET,
			kek: KEK,
			gatewayId: 'gw-1',
		})
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider: 'openai',
			plaintext: 'sk-openai-1234',
			kek: KEK,
		})
		await revokeOrgProviderKey(db, { organizationId: orgId, provider: 'openai' })

		expect(
			(await getOrgProviderKeysForRequest(db, { organizationId: orgId, providers: [], kek: KEK }))
				.size,
		).toBe(0)

		const batch = await getOrgProviderKeysForRequest(db, {
			organizationId: orgId,
			providers: ['anthropic', 'openai', 'google', 'anthropic'],
			kek: KEK,
		})
		expect(batch.size).toBe(3)
		expect(batch.get('anthropic')).toEqual({
			status: 'ok',
			apiKey: SECRET,
			gatewayToken: null,
			gatewayId: 'gw-1',
			baseUrl: null,
		})
		expect(batch.get('openai')).toEqual({ status: 'revoked' })
		expect(batch.get('google')).toEqual({ status: 'missing' })

		const wrongKek = await getOrgProviderKeysForRequest(db, {
			organizationId: orgId,
			providers: ['anthropic'],
			kek: makeKek(),
		})
		expect(wrongKek.get('anthropic')).toEqual({ status: 'invalid' })
	})

	it('uses single-query RETURNING for add/rotate and caches imported KEK CryptoKeys', async () => {
		const orgId = await newOrg()
		const freshKek = makeKek()
		const queries: string[] = []
		const wrappedD1 = new Proxy(env.DB, {
			get(target, prop) {
				if (prop === 'prepare') {
					return (sql: string) => {
						queries.push(sql)
						return target.prepare(sql)
					}
				}
				const value = Reflect.get(target, prop, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		const countedDb = createDb(wrappedD1)
		const importSpy = vi.spyOn(crypto.subtle, 'importKey')
		try {
			await addOrgProviderKey(countedDb, {
				organizationId: orgId,
				provider: 'anthropic',
				plaintext: SECRET,
				kek: freshKek,
			})
			expect(queries).toHaveLength(1)

			queries.length = 0
			const rotated = await rotateOrgProviderKey(countedDb, {
				organizationId: orgId,
				provider: 'anthropic',
				plaintext: ROTATED,
				kek: freshKek,
			})
			expect(queries).toHaveLength(1)
			expect(rotated.last4).toBe('efgh')

			expect(
				await getOrgProviderKeyForRequest(countedDb, {
					organizationId: orgId,
					provider: 'anthropic',
					kek: freshKek,
				}),
			).toMatchObject({ status: 'ok', apiKey: ROTATED })
			// Fresh KEK was imported once and reused across add, rotate, and decrypt.
			expect(importSpy).toHaveBeenCalledTimes(1)

			// Metadata reads never select ciphertext or iv columns.
			queries.length = 0
			await getOrgProviderKey(countedDb, { organizationId: orgId, provider: 'anthropic' })
			await listOrgProviderKeys(countedDb, { organizationId: orgId })
			expect(queries).toHaveLength(2)
			for (const sql of queries) {
				expect(sql).not.toContain('ciphertext')
				expect(sql).not.toContain('"iv"')
			}

			// Concurrent cold multi-provider decryption coalesces importKey to 1 call.
			const freshBatchKek = makeKek()
			const org2 = await newOrg()
			await Promise.all([
				addOrgProviderKey(db, {
					organizationId: org2,
					provider: 'openai',
					plaintext: 'sk-openai-batch-1',
					kek: freshBatchKek,
				}),
				addOrgProviderKey(db, {
					organizationId: org2,
					provider: 'google',
					plaintext: 'AIza-google-batch-2',
					kek: freshBatchKek,
				}),
			])
			// Fresh KEK was imported only once across concurrent adds and subsequent batch decrypt.
			expect(importSpy).toHaveBeenCalledTimes(2)
			const batchResolved = await getOrgProviderKeysForRequest(db, {
				organizationId: org2,
				providers: ['openai', 'google'],
				kek: freshBatchKek,
			})
			expect(batchResolved.get('openai')).toMatchObject({
				status: 'ok',
				apiKey: 'sk-openai-batch-1',
			})
			expect(batchResolved.get('google')).toMatchObject({
				status: 'ok',
				apiKey: 'AIza-google-batch-2',
			})
			expect(importSpy).toHaveBeenCalledTimes(2)
		} finally {
			importSpy.mockRestore()
		}
	})
})
