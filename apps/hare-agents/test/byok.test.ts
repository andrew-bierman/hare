import { describe, expect, it } from 'vitest'
import type { LanguageModel } from 'ai'
import {
	byokProviderOf,
	buildVendorModel,
	ByokError,
	resolveByokLeg,
	type ByokKeyState,
	vendorModelId,
} from '../src/byok'

const ok = (apiKey: string): ByokKeyState => ({ status: 'ok', apiKey })
const lookupFor = (state: ByokKeyState) => async () => state

describe('byokProviderOf', () => {
	it('maps gateway authors to BYOK providers and nothing else', () => {
		expect(byokProviderOf('anthropic/test-claude')).toBe('anthropic')
		expect(byokProviderOf('openai/test-gpt')).toBe('openai')
		expect(byokProviderOf('google/test-gemini')).toBe('google')
		expect(byokProviderOf('@cf/meta/llama')).toBeNull()
		expect(byokProviderOf('deepseek/test-model')).toBeNull()
		expect(byokProviderOf('no-slash')).toBeNull()
	})
})

describe('resolveByokLeg', () => {
	it('returns credits for Workers AI and other models without consulting the store', async () => {
		let consulted = false
		const leg = await resolveByokLeg('@cf/meta/llama', async () => {
			consulted = true
			return { status: 'missing' }
		})
		expect(leg).toEqual({ kind: 'credits' })
		expect(consulted).toBe(false)
	})

	it('returns a byok leg with the decrypted key for a valid key', async () => {
		await expect(
			resolveByokLeg('anthropic/test-claude', lookupFor(ok('test-key'))),
		).resolves.toEqual({ kind: 'byok', provider: 'anthropic', apiKey: 'test-key' })
	})

	it.each([
		['missing', { status: 'missing' }],
		['revoked', { status: 'revoked' }],
		['invalid', { status: 'invalid' }],
	] as const)('fails closed on %s instead of falling through to credits', async (_name, state) => {
		await expect(resolveByokLeg('openai/test-gpt', lookupFor(state))).rejects.toMatchObject({
			name: 'ByokError',
			provider: 'openai',
			status: state.status,
		})
	})

	it('names the provider and the remedy in the error, without leaking a key', async () => {
		const error = await resolveByokLeg(
			'google/test-gemini',
			lookupFor({ status: 'missing' }),
		).catch((e: unknown) => e)
		expect(error).toBeInstanceOf(ByokError)
		expect((error as Error).message).toMatch(/Google/)
		expect((error as Error).message).toMatch(/Settings/)
	})
})

describe('vendorModelId', () => {
	it('strips the provider prefix', () => {
		expect(vendorModelId('anthropic/test-claude')).toBe('test-claude')
		expect(vendorModelId('openai/test-gpt')).toBe('test-gpt')
		expect(vendorModelId('google/test-gemini')).toBe('test-gemini')
	})
})

describe('buildVendorModel', () => {
	it('builds a vendor model carrying the key, with the prefix stripped', () => {
		for (const [provider, id] of [
			['anthropic', 'anthropic/test-claude'],
			['openai', 'openai/test-gpt'],
			['google', 'google/test-gemini'],
		] as const) {
			const model = buildVendorModel(provider, id, 'test-key') as Exclude<LanguageModel, string>
			expect(model.modelId).toBe(id.slice(id.indexOf('/') + 1))
			expect(model.provider).toContain(provider)
		}
	})
})
