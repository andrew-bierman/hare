import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit/browser'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ModelPicker, VoiceModelField } from '../src/components/agent-settings'
import {
	byokCredentialCount,
	byokDeleteDescription,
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

	it('starts and resets to a form without a key', () => {
		expect(initialByokKeyForm()).toEqual({ provider: '', apiKey: '', gatewayId: '', baseUrl: '' })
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

describe('BYOK key card states', () => {
	const key = {
		id: 'k1',
		organizationId: 'org1',
		provider: 'anthropic',
		last4: 'abcd',
		gatewayId: null,
		baseUrl: null,
		status: 'active' as const,
		verifiedAt: null,
		rotatedAt: null,
		createdBy: null,
		createdAt: '2026-12-23T00:00:00.000Z',
		updatedAt: '2026-12-23T00:00:00.000Z',
	}
	const keys = [key, { ...key, id: 'k2', provider: 'openai' }]
	const buttons = (html: string) => html.match(/<button.*?<\/button>/g) ?? []
	const isDisabled = (button: string) => / disabled=""/.test(button)
	const providerInput = (html: string) => html.match(/<input[^>]*-provider"[^>]*>/)?.[0] ?? ''

	it('offers Add key and an editable provider when not rotating', () => {
		const html = render({ keys })
		expect(html).toContain('Add key')
		expect(html).not.toContain('Rotate key')
		expect(html).not.toContain('Cancel')
		expect(providerInput(html)).toContain('-provider"')
		expect(isDisabled(providerInput(html))).toBe(false)
	})

	it('offers Rotate key and Cancel with a locked provider while rotating', () => {
		const html = render({ keys, provider: 'anthropic', rotatingProvider: 'anthropic' })
		expect(html).not.toContain('Add key')
		expect(html).toContain('Enter a new key for anthropic and choose Rotate key')
		expect(isDisabled(providerInput(html))).toBe(true)
		const cancel = buttons(html).find((button) => button.includes('Cancel'))
		expect(cancel).toBeDefined()
		expect(isDisabled(cancel ?? '')).toBe(false)
	})

	it.each(['test', 'delete'] as const)(
		'locks every action and marks only the affected row while a %s is pending',
		(action) => {
			const html = render({
				keys,
				provider: 'openai',
				rotatingProvider: 'openai',
				pending: { action, provider: 'anthropic' },
			})
			expect(buttons(html).length).toBeGreaterThan(0)
			expect(buttons(html).every(isDisabled)).toBe(true)
			expect(html).toMatch(/data-byok-key="anthropic" aria-busy="true"/)
			expect(html).toMatch(/data-byok-key="openai" aria-busy="false"/)
			const spinning = buttons(html).filter((button) => button.includes('data-slot="spinner"'))
			expect(spinning).toHaveLength(1)
			expect(spinning[0]).toContain(action === 'test' ? 'Test' : 'Delete')
		},
	)

	it('renders feedback inside the card with a live role', () => {
		const alert = (kind: 'success' | 'error') => {
			const html = render({ feedback: { kind, message: `${kind} message` } })
			expect(html.startsWith('<div data-slot="card"')).toBe(true)
			expect(html).toContain(`${kind} message`)
			return html.match(/<div data-slot="alert"[^>]*>/)?.[0]
		}
		expect(alert('error')).toContain('role="alert"')
		expect(alert('error')).toContain('text-destructive')
		expect(alert('success')).toContain('role="status"')
		expect(alert('success')).not.toContain('text-destructive')
	})

	it('warns that deleting a key moves to credits or stops custom models', () => {
		const warning = byokDeleteDescription('anthropic')
		expect(warning).toContain('anthropic models with a Hare price are billed to your credits')
		expect(warning).toContain('custom model that relies on this key stop working')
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

describe('Gemini Live in the speech-to-text picker', () => {
	const flux = {
		id: '@cf/test/flux',
		label: 'flux',
		price: { 'per audio minute': 7_700 },
		speakers: [],
	}
	const geminiLive = {
		id: GEMINI_LIVE_STT_MODEL_ID,
		label: 'gemini-transcribe-live-1',
		price: {},
		speakers: [],
	}
	const field = (value: string, models: (typeof flux | typeof geminiLive)[]) =>
		renderToStaticMarkup(
			createElement(VoiceModelField, {
				label: 'Speech to text',
				value,
				models,
				onChange: () => {},
			}),
		)

	it('says it runs on the organization key instead of showing a price', () => {
		const html = field(geminiLive.id, [flux, geminiLive])
		expect(html).toContain('own Google key')
		expect(html).not.toContain('$')
		expect(html).not.toContain('Price not listed')
		expect(html).not.toContain('data-invalid="true"')
	})

	it('gives the reason only when Gemini Live itself is no longer offered', () => {
		const removed = field(geminiLive.id, [flux])
		expect(removed).toContain('data-invalid="true"')
		expect(removed).toContain('needs an active Google key')
		const other = field('@cf/test/gone', [flux])
		expect(other).toContain('@cf/test/gone is not offered. Pick another model.')
	})
})
