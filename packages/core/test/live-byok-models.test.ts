// Pickers offer what the providers list today: every id here is made up, so none can come from the code.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb } from '@hare/data'
import { member, organization, user } from '@hare/data/auth-schema'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoke, listOrgProviderModelsOp, newAgentOptionsOp, type Principal } from '../src'
import type { ProviderFetch } from '../src/byok-endpoint'
import { byokForOrg, clearLiveModelCache } from '../src/live-byok-models'

const db = createDb(env.DB)
const KEK = btoa('0123456789abcdef0123456789abcdef')

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))
beforeEach(() => clearLiveModelCache())

async function orgWithKeys(...providers: string[]) {
	const id = crypto.randomUUID()
	const [userId, orgId] = [`user-${id}`, `org-${id}`]
	const now = new Date()
	await db.insert(user).values({ id: userId, name: 'Ada', email: `${id}@example.test` })
	await db.insert(organization).values({ id: orgId, name: 'Org', slug: orgId, createdAt: now })
	await db
		.insert(member)
		.values({ id: `m-${id}`, organizationId: orgId, userId, role: 'owner', createdAt: now })
	for (const provider of providers)
		await addOrgProviderKey(db, {
			organizationId: orgId,
			provider,
			plaintext: 'test-provider-key',
			kek: KEK,
		})
	const principal: Principal = {
		user: { id: userId, name: 'Ada', email: `${id}@example.test`, image: null },
		isPlatformAdmin: async () => false,
	}
	return { orgId, principal }
}

const publicModel = (
	release_date: string,
	options: { tools?: boolean; output?: string[] } = {},
) => ({
	name: `Released ${release_date}`,
	release_date,
	tool_call: options.tools ?? true,
	modalities: { input: ['text'], output: options.output ?? ['text'] },
})

const google = (name: string, method = 'generateContent') => ({
	name: `models/${name}`,
	supportedGenerationMethods: [method],
})

/** Answers by host; a host left out is down. */
function internet(hosts: Record<string, () => unknown>) {
	return vi.fn<ProviderFetch>(async (url) => {
		const body = hosts[new URL(url).host]
		if (!body) throw new TypeError('down')
		return Response.json(body())
	})
}

const GOOGLE = 'generativelanguage.googleapis.com'
const ids = (models: readonly { id: string }[]) => models.map((m) => m.id)

describe('byokForOrg', () => {
	it('offers what a vendor lists on the key, newest first, each under the job it does', async () => {
		const { orgId } = await orgWithKeys('google')
		const fetch = internet({
			[GOOGLE]: () => ({
				models: [
					google('old-1'),
					google('mid-2'),
					google('mid-2-fast'),
					google('brand-new-3'),
					google('painter-1'),
					google('new-embedding-1'),
					google('new-tts-1'),
					google('new-live-1', 'bidiGenerateContent'),
					google('new-transcribe-live-1', 'bidiGenerateContent'),
				],
			}),
			'models.dev': () => ({
				'google/old-1': publicModel('2025-01-01'),
				'google/mid-2': publicModel('2026-01-01'),
				'google/painter-1': publicModel('2026-06-01', { tools: false, output: ['image'] }),
			}),
		})
		const { models } = await byokForOrg({ db, byokKek: KEK, fetch }, orgId)
		expect(ids(models.chat)).toEqual([
			'google/brand-new-3',
			'google/mid-2-fast',
			'google/mid-2',
			'google/old-1',
		])
		const own = (kind: 'tts' | 'stt' | 'live') =>
			models[kind].filter((m) => m.provider === 'google')
		expect(ids(own('tts'))).toEqual(['google/new-tts-1'])
		expect(own('tts')[0]?.speakers).toContain('Kore')
		expect(ids(own('stt'))).toEqual(['google/new-transcribe-live-1'])
		expect(ids(own('live'))).toEqual(['google/new-live-1'])
	})

	it('suggests the newest public models of a vendor without a key, without their variants', async () => {
		const { orgId } = await orgWithKeys()
		const fetch = internet({
			'models.dev': () => ({
				'anthropic/writer-1': publicModel('2025-01-01'),
				'anthropic/writer-2': publicModel('2026-01-01'),
				'anthropic/writer-2-20260101': publicModel('2026-01-01'),
				'anthropic/writer-2-1': publicModel('2026-06-01'),
				'elsewhere/writer-9': publicModel('2026-01-01'),
			}),
		})
		const { models } = await byokForOrg({ db, byokKek: KEK, fetch }, orgId)
		expect(models.chat).toEqual([
			expect.objectContaining({ id: 'anthropic/writer-2-1', hasKey: false }),
			expect.objectContaining({ id: 'anthropic/writer-2', hasKey: false }),
			expect.objectContaining({ id: 'anthropic/writer-1', hasKey: false }),
		])
	})

	it('serves a stale list at once and refreshes it, and keeps the last good one through an outage', async () => {
		vi.useFakeTimers({ toFake: ['Date'] })
		try {
			const { orgId } = await orgWithKeys('minimax')
			let listed = ['first-1']
			const hosts: Record<string, () => unknown> = {
				'api.minimax.io': () => ({ data: listed.map((id) => ({ id })) }),
			}
			const pending: Promise<unknown>[] = []
			const ctx = {
				db,
				byokKek: KEK,
				fetch: internet(hosts),
				background: (promise: Promise<unknown>) => void pending.push(promise),
			}
			const chat = async () => ids((await byokForOrg(ctx, orgId)).models.chat)
			expect(await chat()).toEqual(['minimax/first-1'])
			listed = ['first-1', 'second-2']
			expect(await chat()).toEqual(['minimax/first-1'])
			vi.setSystemTime(Date.now() + 11 * 60_000)
			expect(await chat()).toEqual(['minimax/first-1'])
			await Promise.all(pending)
			expect(await chat()).toEqual(['minimax/second-2', 'minimax/first-1'])
			delete hosts['api.minimax.io']
			vi.setSystemTime(Date.now() + 11 * 60_000)
			await chat()
			await Promise.all(pending)
			expect(await chat()).toEqual(['minimax/second-2', 'minimax/first-1'])
		} finally {
			vi.useRealTimers()
		}
	})
})

describe('operations', () => {
	it('newAgentOptions and listOrgProviderModels give the same live chat models', async () => {
		const { orgId, principal } = await orgWithKeys('google')
		const deps = {
			db,
			byokKek: KEK,
			fetch: internet({
				[GOOGLE]: () => ({ models: [google('chat-1'), google('chat-2'), google('new-tts-1')] }),
			}),
		}
		const options = await invoke(newAgentOptionsOp, deps, principal, undefined, orgId)
		const listed = await invoke(
			listOrgProviderModelsOp,
			deps,
			principal,
			{ orgId, provider: 'google' },
			orgId,
		)
		expect(ids(options.byokModels)).toEqual(['google/chat-2', 'google/chat-1'])
		expect(ids(listed.models)).toEqual(['google/chat-2', 'google/chat-1'])
	})
})
