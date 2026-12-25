import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import {
	addOrgProviderKey,
	byokFeeMicroUsd,
	ByokKeyError,
	type ByokKeyUnderTest,
	chargeByokFee,
	createDb,
	deleteOrgProviderKey,
	getOrgProviderKey,
	getOrgProviderKeyForRequest,
	grant,
	listOrgProviderKeys,
	resolveByokKey,
	revokeOrgProviderKey,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '../src'
import { organization } from '../src/auth-schema'
import { ledgerEntries, orgProviderKeys } from '../src/schema'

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
		).toEqual({ status: 'ok', apiKey: SECRET, gatewayId: null, baseUrl: null })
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
			{ apiKey: SECRET, baseUrl: 'https://openrouter.ai/api/v1', gatewayId: 'tern' },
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

describe('byok_fee', () => {
	it('computes max(floor, feeBps × estimated cost)', () => {
		expect(byokFeeMicroUsd(100_000, { floorMicroUsd: 1_000, feeBps: 1_000 })).toBe(10_000)
		expect(byokFeeMicroUsd(100, { floorMicroUsd: 1_000, feeBps: 1_000 })).toBe(1_000)
		expect(byokFeeMicroUsd(0, { floorMicroUsd: 0, feeBps: 0 })).toBe(0)
		expect(byokFeeMicroUsd(1, { floorMicroUsd: 0, feeBps: 1_000 })).toBe(1)
	})

	it('charges a byok_fee entry with credential=byok and the estimated cost as base', async () => {
		const orgId = await newOrg()
		await grant(db, { orgId, ref: `grant:${crypto.randomUUID()}`, microUsd: 100_000 })
		expect(
			await chargeByokFee(db, {
				orgId,
				ref: `${orgId}:t1:0:byok_fee`,
				estimatedCostMicroUsd: 50_000,
				floorMicroUsd: 1_000,
				feeBps: 1_000,
				model: 'anthropic/claude-sonnet-4-5',
			}),
		).toBe(true)
		const [entry] = await db
			.select()
			.from(ledgerEntries)
			.where(eq(ledgerEntries.ref, `${orgId}:t1:0:byok_fee`))
		expect(entry).toMatchObject({
			kind: 'charge',
			meter: 'byok_fee',
			credential: 'byok',
			microUsd: -5_000,
			baseMicroUsd: 50_000,
		})
		// Replay is a no-op.
		expect(
			await chargeByokFee(db, {
				orgId,
				ref: `${orgId}:t1:0:byok_fee`,
				estimatedCostMicroUsd: 50_000,
				floorMicroUsd: 1_000,
				feeBps: 1_000,
			}),
		).toBe(false)
	})
})
