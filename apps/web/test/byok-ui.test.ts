import { byokModelOptions } from '@hare/definition'
import { GEMINI_LIVE_STT_MODEL_ID } from '@hare/kit/browser'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ModelPicker, VoiceModelField } from '../src/components/agent-settings/model-pickers'
import { ByokKeysCardView } from '../src/components/byok-keys'
import { ModelList } from '../src/components/model-combobox'
import { customModelCandidate, gatewayModelCandidates, orgByok } from '../src/lib/byok'
import { matchingLiveModels, modelIdExample } from '../src/lib/model-combobox'
import {
	BYOK_GATEWAY_PRESETS,
	byokKeyProblems as formProblems,
	type ByokKeyFormState,
	byokKeyRequest,
	cloudflareKeyForm,
	freeProviderName,
	initialByokKeyForm,
	NO_BYOK_KEY_PROBLEMS,
	rotateKeyForm,
} from '../src/lib/byok-key-form'
import {
	byokCheckFeedback,
	byokCredentialCount,
	byokDeleteDescription,
	byokTestFeedback,
	isByokLedgerEntry,
	redactByokKey,
} from '../src/lib/byok-keys-ui'

const render = (props: Partial<Parameters<typeof ByokKeysCardView>[0]> = {}) =>
	renderToStaticMarkup(
		createElement(ByokKeysCardView, { keys: [], form: initialByokKeyForm(), ...props }),
	)

/** The problems of a "provider" form with these fields filled in. */
const byokKeyProblems = ({
	existingProviders,
	...fields
}: Partial<ByokKeyFormState> & { existingProviders?: readonly string[] }) =>
	formProblems({ ...initialByokKeyForm(), ...fields }, existingProviders)

const savedKey = (fields: {
	provider: string
	baseUrl?: string | null
	status?: 'active' | 'revoked'
}) => ({
	id: `key-${fields.provider}`,
	organizationId: 'org1',
	last4: 'abcd',
	gatewayId: null,
	baseUrl: null,
	status: 'active' as const,
	verifiedAt: null,
	rotatedAt: null,
	createdBy: null,
	createdAt: '2026-12-23T00:00:00.000Z',
	updatedAt: '2026-12-23T00:00:00.000Z',
	...fields,
})
const ACCOUNT = '0123456789abcdef0123456789abcdef'
const UNIFIED = `https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/my-gateway/compat`
const OPENAI_ONLY = `https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/my-gateway/openai`

describe('BYOK key form helpers', () => {
	it('requires a provider and a single-line key', () => {
		expect(byokKeyProblems({ provider: '', apiKey: '' })).toEqual({
			...NO_BYOK_KEY_PROBLEMS,
			provider: 'Enter a provider name.',
			apiKey: 'Enter the provider key.',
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
		).toEqual(NO_BYOK_KEY_PROBLEMS)
	})

	it('asks for a base URL for a provider of the customer’s own, and a model-ID-safe name', () => {
		const own = { provider: 'openrouter', apiKey: 'sk-or-12345678' }
		expect(byokKeyProblems(own).baseUrl).toMatch(/needs a base URL/)
		expect(byokKeyProblems({ ...own, baseUrl: 'https://openrouter.ai/api/v1' }).baseUrl).toBeNull()
		// A gateway on the deployment's own account is the other way to route a custom provider.
		expect(byokKeyProblems({ ...own, gatewayId: 'tern' }).baseUrl).toBeNull()
		// A known vendor has a standard API, so it needs neither.
		expect(byokKeyProblems({ provider: 'openai', apiKey: 'sk-12345678' }).baseUrl).toBeNull()
		expect(byokKeyProblems({ ...own, provider: 'OpenRouter' }).provider).toMatch(/lowercase/)
		expect(byokKeyProblems({ ...own, provider: 'my gateway' }).provider).toMatch(/lowercase/)
		for (const preset of BYOK_GATEWAY_PRESETS) {
			const problems = byokKeyProblems({
				...own,
				provider: preset.provider,
				baseUrl: preset.baseUrl,
			})
			expect(problems.provider, preset.label).toBeNull()
			// A preset with placeholders cannot be saved until they are filled in.
			if (/[<>]/.test(preset.baseUrl)) expect(problems.baseUrl).toMatch(/placeholders/)
			else expect(problems.baseUrl).toBeNull()
		}
		expect(
			byokKeyProblems({
				...own,
				provider: 'cfgateway',
				baseUrl: 'https://gateway.ai.cloudflare.com/v1/acct123/my-gateway/openai',
			}).baseUrl,
		).toBeNull()
	})

	it('adds another gateway beside a saved one instead of replacing its key', () => {
		const saved = ['openrouter', 'cfgateway', 'cfgateway-2']
		const own = { apiKey: 'sk-12345678', baseUrl: 'https://gw.example.com/v1' }
		expect(freeProviderName('litellm', saved)).toBe('litellm')
		expect(freeProviderName('openrouter', saved)).toBe('openrouter-2')
		expect(freeProviderName('cfgateway', saved)).toBe('cfgateway-3')
		// Adding under a saved name would replace that key: the form asks for another name.
		expect(
			byokKeyProblems({ ...own, provider: 'cfgateway', existingProviders: saved }).provider,
		).toMatch(/already saved.*cfgateway-3/)
		expect(
			byokKeyProblems({ ...own, provider: 'cfgateway-3', existingProviders: saved }).provider,
		).toBeNull()
		// Rotating passes no saved names: the same name is the point.
		expect(byokKeyProblems({ ...own, provider: 'cfgateway' }).provider).toBeNull()
		expect(byokKeyProblems({ ...own, provider: 'custom-acme' }).provider).toMatch(/custom- prefix/)
		expect(byokKeyProblems({ ...own, provider: 'dynamic' }).provider).toMatch(/reserved/)
		// Any number of them, and a second key for a vendor under a name of its own.
		for (const provider of ['openai-eu', 'acme.proxy_1', 'cfgateway-40']) {
			expect(byokKeyProblems({ ...own, provider, existingProviders: saved })).toEqual(
				NO_BYOK_KEY_PROBLEMS,
			)
		}
	})

	it('says on the card that own keys are unlimited and not billed by Hare', () => {
		const html = render({})
		expect(html).toContain('Add as many provider keys and gateways of your own as you need')
		expect(html).toContain('Hare does not bill model usage that runs on them')
	})

	it('separates a connection (gateway or key) from a custom model on the add form', () => {
		const html = render({})
		expect(html).toContain('>Provider key or custom gateway</button>')
		expect(html).not.toContain('Another provider or gateway')
		expect(html).toContain('This adds a connection')
		expect(html).toContain('It does not choose a model')
		expect(html).toContain('a custom model is any model ID you then type')
		expect(html).toContain('Custom gateway presets:')
		// The Cloudflare form says the same, without the other form's URL field.
		const cloudflare = render({ form: cloudflareKeyForm([]) })
		expect(cloudflare).toContain('This adds a connection')
		expect(cloudflare).toContain('is a custom model you')
	})

	it('says what a key test found, with the provider’s reason', () => {
		expect(byokTestFeedback('openai', { ok: true })).toEqual({
			kind: 'success',
			message: 'Key for openai works.',
		})
		expect(
			byokTestFeedback('openai', {
				ok: false,
				reason: 'invalid',
				detail: 'api.openai.com refused the key (HTTP 401).',
			}),
		).toEqual({
			kind: 'error',
			message: 'The openai key was refused. api.openai.com refused the key (HTTP 401).',
		})
		expect(
			byokTestFeedback('openrouter', {
				ok: false,
				reason: 'unreachable',
				detail: 'openrouter.ai did not answer.',
			}).message,
		).toBe(
			'Could not check the openrouter key: its endpoint is unreachable. openrouter.ai did not answer.',
		)
		expect(byokTestFeedback('openai', { ok: false, reason: 'revoked' }).message).toBe(
			'Key for openai is revoked.',
		)
	})

	it('tells a Hare-hosted gateway ID apart from a base URL, and offers own-gateway presets', () => {
		const html = render({})
		expect(html).toContain('Hare-hosted AI Gateway ID (optional)')
		expect(html).toContain('this Hare deployment’s own Cloudflare account')
		expect(html).toContain('data-byok-gateway-presets')
		for (const preset of BYOK_GATEWAY_PRESETS) expect(html).toContain(`>${preset.label}</button>`)
	})

	it('starts and resets to a form without a key', () => {
		expect(initialByokKeyForm()).toMatchObject({ provider: '', apiKey: '', gatewayToken: '' })
	})

	it('redacts the submitted key from error messages', () => {
		expect(
			redactByokKey('bad sk-secret-1234 cf-token-5678', ['sk-secret-1234', 'cf-token-5678']),
		).toBe('bad [redacted] [redacted]')
		expect(redactByokKey('no key here', [''])).toBe('no key here')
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
		expect(html).toContain('Custom gateway URL (optional)')
	})
})

describe('Cloudflare AI Gateway form', () => {
	const form = (fields: Partial<ByokKeyFormState> = {}): ByokKeyFormState => ({
		...cloudflareKeyForm([]),
		accountId: ACCOUNT,
		cloudflareGatewayId: 'my-gateway',
		...fields,
	})

	it('is a first choice on the card, with its own fields and no URL to paste', () => {
		expect(render()).toContain('>Cloudflare AI Gateway</button>')
		const html = render({ form: form() })
		for (const label of ['Account ID', 'Gateway ID', 'Gateway token', 'Provider key (optional)'])
			expect(html).toContain(`>${label}</label>`)
		expect(html).not.toContain('Base URL')
		expect(html).toContain('Test connection')
	})

	it('builds the unified endpoint and sends only the secrets that were given', () => {
		expect(byokKeyRequest(form({ gatewayToken: ' cf-token-12345678 ' }))).toEqual({
			provider: 'cfgateway',
			apiKey: null,
			gatewayToken: 'cf-token-12345678',
			gatewayId: null,
			baseUrl: UNIFIED,
		})
		expect(byokKeyRequest(form({ apiKey: 'sk-12345678' }))).toMatchObject({
			apiKey: 'sk-12345678',
			gatewayToken: null,
		})
	})

	it('needs both IDs and at least one secret', () => {
		expect(formProblems(form({ gatewayToken: 'cf-token-12345678' }))).toEqual(NO_BYOK_KEY_PROBLEMS)
		expect(formProblems(form({ apiKey: 'sk-12345678' }))).toEqual(NO_BYOK_KEY_PROBLEMS)
		expect(formProblems(form()).gatewayToken).toMatch(/gateway token, a provider key, or both/)
		expect(formProblems(form({ accountId: 'me@example.com' })).accountId).toMatch(/32 letters/)
		expect(formProblems(form({ cloudflareGatewayId: 'a/b' })).cloudflareGatewayId).toMatch(/dashes/)
	})

	it('adds a second gateway under a free name', () => {
		expect(cloudflareKeyForm(['cfgateway']).provider).toBe('cfgateway-2')
	})

	it('rotates a unified gateway by its IDs and leaves an older /openai key on its own path', () => {
		expect(rotateKeyForm(savedKey({ provider: 'cfgateway', baseUrl: UNIFIED }))).toMatchObject({
			kind: 'cloudflare',
			accountId: ACCOUNT,
			cloudflareGatewayId: 'my-gateway',
		})
		const old = rotateKeyForm(savedKey({ provider: 'cfgateway', baseUrl: OPENAI_ONLY }))
		expect(old.kind).toBe('provider')
		expect(byokKeyRequest({ ...old, apiKey: 'sk-12345678' }).baseUrl).toBe(OPENAI_ONLY)
	})

	it('says when a saved gateway reaches one provider only', () => {
		const html = (baseUrl: string) =>
			render({ keys: [savedKey({ provider: 'cfgateway', baseUrl })] })
		expect(html(OPENAI_ONLY)).toContain('One provider only (openai)')
		expect(html(UNIFIED)).toContain('Cloudflare AI Gateway: my-gateway')
		expect(html(UNIFIED)).not.toContain('One provider only')
	})

	it('says a tested connection is not saved, and what was not tested', () => {
		expect(byokCheckFeedback(form(), { ok: true }).message).toBe(
			'cfgateway is connected but not saved yet.',
		)
		expect(byokCheckFeedback(form({ apiKey: 'sk-12345678' }), { ok: true }).message).toContain(
			'provider key is checked when an agent first uses it',
		)
		expect(byokCheckFeedback(form(), { ok: false, reason: 'invalid' }).kind).toBe('error')
	})
})

describe('model picker suggestions', () => {
	const byok = orgByok('org1', [
		savedKey({ provider: 'cfgateway', baseUrl: UNIFIED }),
		savedKey({ provider: 'openai' }),
		savedKey({ provider: 'old', baseUrl: OPENAI_ONLY }),
		savedKey({ provider: 'gone', baseUrl: UNIFIED, status: 'revoked' }),
	])

	it('knows which keys are unified gateways', () => {
		expect([...byok.unifiedGateways]).toEqual(['cfgateway'])
		expect([...byok.activeProviders]).toEqual(['cfgateway', 'openai', 'old'])
	})

	it('offers a typed model on the gateway when there is no key for its provider', () => {
		const on = (input: string) => gatewayModelCandidates(input, { ...byok, models: [] })
		expect(on('anthropic/some-model')).toEqual(['cfgateway/anthropic/some-model'])
		expect(on('@cf/meta/some-model')).toEqual(['cfgateway/workers-ai/@cf/meta/some-model'])
		// These already run on a key of their own.
		expect(on('openai/some-model')).toEqual([])
		expect(on('cfgateway/openai/some-model')).toEqual([])
		expect(on('not a model')).toEqual([])
	})

	it('shows concrete, valid examples per kind and skips unsupported voice providers', () => {
		expect(modelIdExample('chat', byok)).toMatch(/^cfgateway\/anthropic\//)
		expect(modelIdExample('tts', byok)).toBe('openai/gpt-4o-mini-tts')
		expect(modelIdExample('stt', byok)).toBe('openai/whisper-1')

		const chatOnly = orgByok('org1', [savedKey({ provider: 'anthropic' })])
		expect(modelIdExample('chat', chatOnly)).toBe('anthropic/<model>')
		expect(modelIdExample('tts', chatOnly)).toBe('openai/gpt-4o-mini-tts')
		expect(modelIdExample('stt', chatOnly)).toBe('openai/whisper-1')

		const minimaxOnly = orgByok('org1', [savedKey({ provider: 'minimax' })])
		expect(modelIdExample('tts', minimaxOnly)).toBe('minimax/speech-2.8-hd')
		expect(modelIdExample('stt', minimaxOnly)).toBe('openai/whisper-1')

		const googleOnly = orgByok('org1', [savedKey({ provider: 'google' })])
		expect(modelIdExample('tts', googleOnly)).toBe('google/gemini-3.8-flash-tts')
		expect(modelIdExample('stt', googleOnly)).toBe(GEMINI_LIVE_STT_MODEL_ID)

		const none = orgByok('org1', [])
		expect(modelIdExample('chat', none)).toBe('openai/<model>')
		expect(modelIdExample('tts', none)).toBe('openai/gpt-4o-mini-tts')
		expect(modelIdExample('stt', none)).toBe('openai/whisper-1')
	})

	it('narrows a long live list as you type and never repeats a listed model', () => {
		const models = Array.from({ length: 120 }, (_, i) => ({ id: `gw/a/m-${i}`, label: `M ${i}` }))
		const all = matchingLiveModels({ models, listed: [{ id: 'gw/a/m-0' }], search: '' })
		expect(all.shown).toHaveLength(50)
		expect(all.shown[0].id).toBe('gw/a/m-1')
		expect(all.more).toBe(69)
		expect(matchingLiveModels({ models, listed: [], search: 'M-119' })).toEqual({
			shown: [models[119]],
			more: 0,
		})
	})

	it('refuses a gateway model that does not name its provider', () => {
		const html = renderToStaticMarkup(
			createElement(ModelPicker, {
				label: 'Chat model',
				value: 'cfgateway/some-model',
				models: [],
				byokModels: [],
				byok,
				onChange: () => {},
			}),
		)
		expect(html).toContain('does not say which provider to use')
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
		const html = render({
			keys,
			form: { ...initialByokKeyForm(), provider: 'anthropic' },
			rotatingProvider: 'anthropic',
		})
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
				form: { ...initialByokKeyForm(), provider: 'openai' },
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
		{ credential: 'byok', meter: 'byok_fee', microUsd: 0 },
		{ credential: 'credits', meter: 'tokens', microUsd: -5000 },
		{ credential: 'byok', meter: 'byok_fee', microUsd: 0 },
	]
	it('identifies byok credential / byok_fee entries', () => {
		expect(isByokLedgerEntry(entries[0])).toBe(true)
		expect(isByokLedgerEntry(entries[1])).toBe(false)
		expect(byokCredentialCount(entries)).toBe(2)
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
		// A model of the customer's own gateway keeps the upstream's own slashes.
		expect(customModelCandidate('openrouter/anthropic/claude-sonnet-4', catalog)).toBe(
			'openrouter/anthropic/claude-sonnet-4',
		)
	})

	it('renders ModelPicker without data-invalid when the custom model is backed by an active BYOK key', () => {
		const validHtml = renderToStaticMarkup(
			createElement(ModelPicker, {
				label: 'Chat model',
				value: 'custom-myproxy/my-model',
				models: catalog,
				byokModels: [],
				byok: orgByok('org1', [savedKey({ provider: 'myproxy' })]),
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
				byokModels: [],
				byok: orgByok('org1', []),
				onChange: () => {},
			}),
		)
		expect(invalidHtml).toContain('data-invalid="true"')
	})
})

describe('voice model pickers', () => {
	const flux = {
		id: '@cf/test/flux',
		label: 'flux',
		price: { 'per audio minute': 7_700 },
		speakers: [],
	}
	const field = (options: { kind?: 'tts' | 'stt'; value: string; keys?: string[] }) => {
		const { kind = 'stt', value, keys = [] } = options
		const byok = orgByok(
			'org1',
			keys.map((provider) => savedKey({ provider })),
		)
		return renderToStaticMarkup(
			createElement(VoiceModelField, {
				label: 'Speech model',
				kind,
				value,
				models: [flux],
				byokModels: byokModelOptions({ kind, activeProviders: byok.activeProviders }),
				byok,
				onChange: () => {},
			}),
		)
	}

	it('says a model runs on the organization key instead of showing a price', () => {
		const html = field({ value: GEMINI_LIVE_STT_MODEL_ID, keys: ['google'] })
		expect(html).toContain('own Google key')
		expect(html).not.toContain('$')
		expect(html).not.toContain('data-invalid="true"')
	})

	it('accepts a typed model of any provider with a key and labels custom models', () => {
		const html = field({ kind: 'tts', value: 'groq/playai-tts', keys: ['groq'] })
		expect(html).toContain('Custom model (groq/playai-tts)')
		expect(html).toContain('own groq key')
		expect(html).not.toContain('data-invalid="true"')
	})

	it('renders ModelList with clear custom format hints, voice key notes, and provider problems', () => {
		const renderList = (options: {
			kind: 'chat' | 'tts' | 'stt'
			initialSearch?: string
			keys?: ReturnType<typeof savedKey>[]
		}) =>
			renderToStaticMarkup(
				createElement(
					QueryClientProvider,
					{ client: new QueryClient() },
					createElement(ModelList, {
						kind: options.kind,
						value: '',
						models: [{ id: flux.id, label: flux.label, detail: '$0.0077 per audio minute' }],
						byokModels: [],
						byok: orgByok('org1', options.keys ?? []),
						onChoose: () => {},
						initialSearch: options.initialSearch,
					}),
				),
			)

		const noSlash = renderList({ kind: 'tts', initialSearch: 'gpt-4o-mini-tts' })
		expect(noSlash).toContain('Search models or type a custom provider/model ID...')
		expect(noSlash).toContain('&lt;provider&gt;/&lt;model&gt;')
		expect(noSlash).toContain('openai/gpt-4o-mini-tts')
		expect(noSlash).toContain('OpenAI, OpenAI-compatible, Google, or MiniMax (TTS) keys')
		expect(noSlash).toContain('/compat')

		const typedChat = renderList({
			kind: 'chat',
			initialSearch: 'mistral/unlisted-model',
			keys: [savedKey({ provider: 'mistral' })],
		})
		expect(typedChat).toContain('Custom model (what you typed)')
		expect(typedChat).toContain('Use custom model: mistral/unlisted-model')
		expect(typedChat).toContain('Custom model, runs on your provider key (BYOK)')
		expect(typedChat).toContain('That is a custom model.')

		const onGateway = renderList({
			kind: 'chat',
			initialSearch: 'mistral/unlisted-model',
			keys: [savedKey({ provider: 'cfgateway', baseUrl: UNIFIED })],
		})
		expect(onGateway).toContain('Custom model, routed through your Cloudflare AI Gateway')

		const noKeys = renderList({ kind: 'chat' })
		expect(noKeys).toContain('add one under Provider keys (BYOK) on the Usage page')

		const unsupported = renderList({
			kind: 'tts',
			initialSearch: 'anthropic/claude-sonnet-4-5',
			keys: [savedKey({ provider: 'anthropic' })],
		})
		expect(unsupported).toContain('role="alert"')
		expect(unsupported).toContain('cannot use it for text-to-speech')

		const gatewayVoice = renderList({
			kind: 'stt',
			initialSearch: 'cfgateway/openai/whisper-1',
			keys: [savedKey({ provider: 'cfgateway', baseUrl: UNIFIED })],
		})
		expect(gatewayVoice).toContain('role="alert"')
		expect(gatewayVoice).toContain('Cloudflare AI Gateway runs chat models only')
	})

	it('gives the reason a model cannot be saved', () => {
		const noKey = field({ value: GEMINI_LIVE_STT_MODEL_ID })
		expect(noKey).toContain('data-invalid="true"')
		expect(noKey).toContain('needs an active Google key')
		expect(field({ kind: 'tts', value: 'minimax/speech-2.8-hd', keys: ['minimax'] })).not.toContain(
			'data-invalid="true"',
		)
		expect(field({ kind: 'stt', value: 'minimax/speech-2.8-hd', keys: ['minimax'] })).toContain(
			'cannot use it for speech-to-text',
		)
		expect(
			field({ kind: 'tts', value: 'anthropic/claude-opus-5-6', keys: ['anthropic'] }),
		).toContain('cannot use it for text-to-speech')
		expect(field({ value: '@cf/test/gone' })).toContain('@cf/test/gone is no longer offered.')
	})
})
