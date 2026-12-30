import { describe, expect, it } from 'vitest'
import {
	byokFeeMicroUsd,
	decryptProviderKey,
	encryptProviderKey,
	maskProviderKey,
	providerForModelId,
	providerKeyAad,
	validateProviderKey,
} from '../src/byok'

function makeTestKek(): string {
	const bytes = new Uint8Array(32)
	crypto.getRandomValues(bytes)
	let binary = ''
	for (const b of bytes) binary += String.fromCharCode(b)
	return btoa(binary)
}

describe('providerForModelId', () => {
	it('maps gateway catalog prefixes to BYOK providers', () => {
		expect(providerForModelId('anthropic/claude-sonnet-4-5')).toBe('anthropic')
		expect(providerForModelId('openai/gpt-5')).toBe('openai')
		expect(providerForModelId('google/gemini-2.5-pro')).toBe('google')
		expect(providerForModelId('@cf/openai/gpt-oss-120b')).toBeNull()
		expect(providerForModelId('deepseek/chat')).toBeNull()
	})
})

describe('byokFeeMicroUsd', () => {
	it('applies the floor when the percentage is smaller', () => {
		expect(byokFeeMicroUsd({ baseMicroUsd: 100, feeBps: 1000, floorMicroUsd: 1000 })).toBe(1000)
	})
	it('rounds up the percentage when it exceeds the floor', () => {
		expect(byokFeeMicroUsd({ baseMicroUsd: 100_001, feeBps: 1000, floorMicroUsd: 1000 })).toBe(
			10_001,
		)
	})
	it('rejects negative inputs', () => {
		expect(() => byokFeeMicroUsd({ baseMicroUsd: -1, feeBps: 1000, floorMicroUsd: 1000 })).toThrow()
	})
})

describe('masking and validation', () => {
	it('shows only the last four characters', () => {
		expect(maskProviderKey('sk-ant-12345678')).toBe('••••5678')
	})
	it('rejects whitespace and short keys', () => {
		expect(() => validateProviderKey('sk- short')).toThrow()
		expect(() => validateProviderKey('short')).toThrow()
		expect(validateProviderKey('  sk-ant-12345678  ')).toBe('sk-ant-12345678')
	})
})

describe('provider key encryption', () => {
	it('round-trips with the right KEK and AAD, and fails on a different AAD', async () => {
		const kek = makeTestKek()
		const aad = providerKeyAad({ organizationId: 'org-1', provider: 'anthropic' })
		const { ciphertext, iv } = await encryptProviderKey({ kek, plaintext: 'sk-ant-secret', aad })
		expect(ciphertext).not.toContain('sk-ant-secret')
		expect(await decryptProviderKey({ kek, ciphertext, iv, aad })).toBe('sk-ant-secret')
		await expect(
			decryptProviderKey({
				kek,
				ciphertext,
				iv,
				aad: providerKeyAad({ organizationId: 'org-2', provider: 'anthropic' }),
			}),
		).rejects.toThrow()
	})
})
