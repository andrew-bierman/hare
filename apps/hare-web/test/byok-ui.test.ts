import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ModelPicker } from '../src/components/agent-settings'
import {
	afterByokKeySaved,
	byokCredentialCount,
	byokFeeTotalMicroUsd,
	byokKeyProblems,
	ByokKeysCardView,
	initialByokKeyForm,
	isByokLedgerEntry,
	redactByokKey,
} from '../src/components/byok-keys'
import { customModelCandidate, isByokCustomModel } from '../src/lib/byok'

const render = (props: Partial<Parameters<typeof ByokKeysCardView>[0]> = {}) =>
	renderToStaticMarkup(
		createElement(ByokKeysCardView, {
			keys: [],
			provider: '',
			apiKey: '',
			...props,
		}),
	)

describe('BYOK key form helpers', () => {
	it('requires a provider and a single-line key', () => {
		expect(byokKeyProblems({ provider: '', apiKey: '' })).toEqual({
			provider: 'Enter a provider name.',
			apiKey: 'Enter the provider key.',
			gatewayId: null,
			baseUrl: null,
		})
		expect(byokKeyProblems({ provider: 'anthropic', apiKey: 'a\nb' }).apiKey).toMatch(/single line/)
		expect(
			byokKeyProblems({ provider: 'minimax', apiKey: 'sk-12345678', baseUrl: 'not-a-url' }).baseUrl,
		).toMatch(/valid URL/)
		expect(
			byokKeyProblems({
				provider: 'minimax',
				apiKey: 'sk-12345678',
				gatewayId: 'tern',
				baseUrl: 'https://api.minimax.io/v1',
			}),
		).toEqual({
			provider: null,
			apiKey: null,
			gatewayId: null,
			baseUrl: null,
		})
	})

	it('never keeps the key in form state after save', () => {
		expect(initialByokKeyForm()).toEqual({ provider: '', apiKey: '', gatewayId: '', baseUrl: '' })
		expect(afterByokKeySaved()).toEqual({ provider: '', apiKey: '', gatewayId: '', baseUrl: '' })
	})

	it('redacts the submitted key from error messages', () => {
		expect(redactByokKey('bad key sk-secret-1234', 'sk-secret-1234')).toBe('bad key [redacted]')
		expect(redactByokKey('no key here', '')).toBe('no key here')
	})

	it('renders masked metadata only, never a plaintext key', () => {
		const html = render({
			keys: [
				{
					id: 'k1',
					organizationId: 'org1',
					provider: 'anthropic',
					last4: 'abcd',
					gatewayId: 'tern',
					baseUrl: 'https://api.minimax.io/v1',
					status: 'active',
					verifiedAt: null,
					rotatedAt: null,
					createdBy: null,
					createdAt: '2026-12-23T00:00:00.000Z',
					updatedAt: '2026-12-23T00:00:00.000Z',
				},
			],
		})
		expect(html).toContain('anthropic')
		expect(html).toContain('••••abcd')
		expect(html).toContain('gateway: tern')
		expect(html).toContain('https://api.minimax.io/v1')
		expect(html).not.toContain('sk-')
		expect(html).toContain('Test')
		expect(html).toContain('Rotate')
		expect(html).toContain('Delete')
		expect(html).toContain('minimax')
		expect(html).toContain('Gateway ID (optional)')
		expect(html).toContain('Base URL (optional)')
	})
})

describe('BYOK usage helpers', () => {
	const entries = [
		{ credential: 'byok', meter: 'byok_fee', microUsd: -1000 },
		{ credential: 'credits', meter: 'tokens', microUsd: -5000 },
		{ credential: 'byok', meter: 'byok_fee', microUsd: -2000 },
	]
	it('identifies byok credential / byok_fee entries', () => {
		expect(isByokLedgerEntry(entries[0])).toBe(true)
		expect(isByokLedgerEntry(entries[1])).toBe(false)
		expect(byokCredentialCount(entries)).toBe(2)
	})
	it('sums only byok_fee charges', () => {
		expect(byokFeeTotalMicroUsd(entries)).toBe(-3000)
	})
})

describe('BYOK custom model picker helpers', () => {
	const catalog = [
		{
			id: '@cf/meta/llama-3.1-8b-instruct',
			label: 'Llama 3.1',
			price: { input: 10, output: 20 },
			contextWindow: 8192,
			maxOutputTokens: null,
			efforts: [],
			supportsVision: false,
			supportsStructuredOutput: true,
			supportsReasoning: false,
			cacheWrite: null,
			deprecationDate: null,
		},
	]

	it('recognizes valid custom model IDs not in the catalog', () => {
		expect(customModelCandidate('  custom-myproxy/my-model  ', catalog)).toBe(
			'custom-myproxy/my-model',
		)
		expect(customModelCandidate('@cf/meta/llama-3.1-8b-instruct', catalog)).toBeNull()
		expect(customModelCandidate('no-slash', catalog)).toBeNull()
		expect(customModelCandidate('dynamic/foo', catalog)).toBeNull()
	})

	it('validates BYOK-backed custom models against active org providers', () => {
		const active = new Set(['myproxy'])
		expect(isByokCustomModel('custom-myproxy/my-model', active)).toBe(true)
		expect(isByokCustomModel('anthropic/claude-custom', active)).toBe(false)
		expect(isByokCustomModel('@cf/meta/llama', active)).toBe(false)
	})

	it('renders ModelPicker without data-invalid when the custom model is backed by an active BYOK key', () => {
		const validHtml = renderToStaticMarkup(
			createElement(ModelPicker, {
				label: 'Chat model',
				value: 'custom-myproxy/my-model',
				models: catalog,
				activeByokProviders: new Set(['myproxy']),
				onChange: () => {},
			}),
		)
		expect(validHtml).toContain('custom-myproxy/my-model')
		expect(validHtml).not.toContain('data-invalid="true"')

		const invalidHtml = renderToStaticMarkup(
			createElement(ModelPicker, {
				label: 'Chat model',
				value: 'custom-myproxy/my-model',
				models: catalog,
				activeByokProviders: new Set<string>(),
				onChange: () => {},
			}),
		)
		expect(invalidHtml).toContain('data-invalid="true"')
	})
})
