import {
	DEFAULT_CHAT_MODEL_ID,
	DEFAULT_FALLBACK_MODEL_ID,
	DEFAULT_STT_MODEL_ID,
	DEFAULT_TTS_MODEL_ID,
} from '@hare/kit/browser'
import { describe, expect, it } from 'vitest'
import { parseDefinition, TOOL_APPROVAL_GROUPS } from './index'
import { effortLabel } from './effort'
import { buildSettingsSpec } from './settings-spec'
import { NATIVE_ELEMENT_TYPES } from './settings-layout'
import { defaultDefinition, fakeCatalog, sent } from './settings-spec.example'

/** The spec the native app renders; the same build the committed example comes from. */
function spec(definition = defaultDefinition, orgTimezone = 'UTC') {
	return buildSettingsSpec({ definition, canEdit: true, sent, catalog: fakeCatalog, orgTimezone })
}

describe('the settings spec tells the truth', () => {
	it('only emits element types the native catalog can render', () => {
		const types = new Set(Object.values(spec().elements).map((element) => element.type))
		for (const type of types) {
			expect(NATIVE_ELEMENT_TYPES as readonly string[]).toContain(type)
		}
	})

	it('states the reasoning effort the fallback leg is sent', () => {
		const hint = spec().elements['model.fallbackId']?.props.hint as string
		expect(hint).toContain('Reasoning effort sent: Low.')
		expect(hint).toContain('Compaction summary effort: Low.')
		expect(hint).toContain('falls back only to a model that is also on your own key')
		expect(hint).not.toContain('no fallback leg runs')
	})

	it('states that a compaction summary runs with reasoning off where the fallback allows it', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: DEFAULT_CHAT_MODEL_ID, fallbackId: '@cf/test/thinker' },
			instructions: 'Be helpful.',
		})
		const catalog = {
			...fakeCatalog,
			chat: [
				...fakeCatalog.chat,
				{
					...fakeCatalog.chat[1]!,
					id: '@cf/test/thinker',
					efforts: ['none', 'low', 'high'],
				},
			],
		}
		const hint = buildSettingsSpec({
			definition,
			canEdit: true,
			sent,
			catalog,
			orgTimezone: 'UTC',
		}).elements['model.fallbackId']?.props.hint as string
		expect(hint).toContain('Compaction summary effort: Off.')
	})

	it('says when the fallback model is the chat model, so no fallback leg runs', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: DEFAULT_CHAT_MODEL_ID, fallbackId: DEFAULT_CHAT_MODEL_ID },
			instructions: 'Be helpful.',
		})
		const hint = spec(definition).elements['model.fallbackId']?.props.hint as string
		expect(hint).toContain('Same as the chat model, so no fallback leg runs.')
	})

	it("names what each leg's sampling is clamped to", () => {
		const definition = parseDefinition({
			name: 'A',
			model: {
				id: 'anthropic/claude-sonnet-4-5',
				fallbackId: DEFAULT_FALLBACK_MODEL_ID,
				sampling: { temperature: 1.5, presencePenalty: 0.5 },
			},
			instructions: 'Be helpful.',
		})
		const footer = spec(definition).elements['section-model-1']?.props.footer as string
		expect(footer).toContain('Effective now')
		expect(footer).toContain('chat model anthropic/claude-sonnet-4-5')
		expect(footer).toContain('temperature 1.5 → 1')
		expect(footer).toContain('presencePenalty omitted (Anthropic)')
		// The fallback leg runs on another provider, so it keeps the requested values.
		expect(footer).not.toContain(`fallback model ${DEFAULT_FALLBACK_MODEL_ID}`)
	})

	it('states the prompt caching session affinity actually buys', () => {
		const hint = spec().elements['model.sessionAffinity']?.props.hint as string
		expect(hint).toContain('Effective: Replica affinity (x-session-affinity).')
	})

	it('names the time zone the daily spend cap counts over', () => {
		const hint = spec(defaultDefinition, 'Europe/London').elements['limits.dailyCapUsd']?.props
			.hint as string
		expect(hint).toContain("organization's billing time zone (Europe/London)")
		expect(hint).not.toContain('in its time zone')
	})

	it('says what the agent time zone is for', () => {
		const hint = spec().elements.timezone?.props.hint as string
		expect(hint).toContain('Reminders and scheduled tasks use it')
		expect(hint).toContain("daily spend cap follows the organization's billing time zone")
	})

	it('states the effective MCP connect timeout, context blocks, and voice key terms', () => {
		const defaults = spec()
		expect(defaults.elements['mcp.connectTimeoutMs']?.props.hint).toContain(
			'Effective: 5000 ms (5 s) — turns wait up to 5 s for MCP servers to connect.',
		)
		expect(defaults.elements.blocks?.props.hint).toContain('Effective: no custom context blocks.')
		expect(defaults.elements['voice.keyterms']?.props.hint).toContain(
			'Effective: no key terms — default speech recognition.',
		)

		const custom = spec(
			parseDefinition({
				...defaultDefinition,
				mcp: { ...defaultDefinition.mcp, connectTimeoutMs: 0 },
				blocks: [
					{ label: 'notes', description: 'Running notes', writable: true },
					{ label: 'reference', description: 'Reference', writable: false },
				],
				voice: { ...defaultDefinition.voice, keyterms: ['Hare', 'Nova-3'] },
			}),
		)
		expect(custom.elements['mcp.connectTimeoutMs']?.props.hint).toContain(
			'Effective: 0 ms — turns start without waiting for MCP servers.',
		)
		expect(custom.elements.blocks?.props.hint).toContain(
			'Effective: 2 custom context blocks (1 writable, 1 read-only).',
		)
		expect(custom.elements['voice.keyterms']?.props.hint).toContain(
			'Effective: 2 key terms sent to speech recognition.',
		)
		expect(
			spec(parseDefinition({ ...defaultDefinition, voice: { keyterms: ['Hare'] } })).elements[
				'voice.keyterms'
			]?.props.hint,
		).toContain('Effective: 1 key term sent to speech recognition.')
	})

	it('states the response schema instead of emitting an element no renderer knows', () => {
		const element = spec().elements.responseSchema
		expect(element?.type).toBe('Notice')
		expect(element?.props.text).toContain('No response schema')
	})

	it('offers the approval mode of every built-in tool', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		for (const tool of TOOL_APPROVAL_GROUPS) {
			const element = spec.elements[`tools.approval.${tool}`]
			expect(element?.type).toBe('Picker')
			const options = element?.props.options as Array<{ value: string }>
			expect(options.map((o) => o.value)).toEqual(['off', 'ask', 'always'])
		}
	})
})

describe('the definition defaults come from the catalog', () => {
	it('takes its default model, fallback, and voice ids from @hare/kit', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: DEFAULT_CHAT_MODEL_ID },
			instructions: 'Be helpful.',
		})
		expect(definition.model.id).toBe(DEFAULT_CHAT_MODEL_ID)
		expect(definition.model.fallbackId).toBe(DEFAULT_FALLBACK_MODEL_ID)
		expect(definition.voice.tts.model).toBe(DEFAULT_TTS_MODEL_ID)
		expect(definition.voice.stt.model).toBe(DEFAULT_STT_MODEL_ID)
	})
})

describe('effortLabel', () => {
	it('never shows the provider default as off', () => {
		expect(effortLabel('provider-default')).toBe("Provider default (hare can't set this)")
		expect(effortLabel('none')).toBe('Off')
		expect(effortLabel('high')).toBe('High')
	})
})
