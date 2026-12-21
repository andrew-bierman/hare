import { VOICE_TURN_INSTRUCTIONS } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import { ZodError } from 'zod'
import inputSchemaFile from '../schema/agent-definition.v1.input.schema.json'
import outputSchemaFile from '../schema/agent-definition.v1.schema.json'
import {
	AgentDefinitionV1,
	agentDefinitionJsonSchema,
	assistantTemplate,
	capabilitiesOf,
	effectiveEffort,
	LockedOverrideError,
	liveCapabilities,
	parseDefinition,
	resolve,
	type TemplateDefinition,
	WITHHELD_KEYS,
} from './index'

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
}

describe('AgentDefinitionV1', () => {
	it('fills every default from a minimal (older) stored definition', () => {
		const def = parseDefinition(minimal)
		expect(def.schema).toBe('hare.agent/v1')
		expect(def.model).toMatchObject({
			fallbackId: '@cf/google/gemma-4-26b-a4b-it',
			reasoningEffort: 'provider-default',
			requestTimeoutMs: 60_000,
		})
		expect(def.session).toEqual({
			compactAfterTokens: 80_000,
			keepRecentTokens: 20_000,
			trigger: 'reported',
			overflowGuardTokens: 100_000,
		})
		expect(def.loop.messageConcurrency).toBe('queue')
		expect(def.tools.maxResultChars).toBe(8_000)
		expect(def.voice).toMatchObject({
			enabled: false,
			stt: { model: '@cf/deepgram/flux' },
			tts: { model: '@cf/deepgram/aura-1', speaker: 'asteria' },
			turnInstructions: VOICE_TURN_INSTRUCTIONS,
		})
		expect(def.mcp.servers).toEqual([])
		expect(def.timezone).toBe('UTC')
	})

	it('keeps defaults inside a partially stored section', () => {
		const def = parseDefinition({ ...minimal, voice: { enabled: true, tts: { speaker: 'luna' } } })
		expect(def.voice.tts).toEqual({ model: '@cf/deepgram/aura-1', speaker: 'luna' })
		expect(def.voice.plainSpeech).toBe(true)
	})

	it.each([
		['model id', { model: { id: 'gpt-4o' } }],
		['effort', { model: { id: '@cf/a/b', reasoningEffort: 'turbo' } }],
		['maxSteps', { loop: { maxSteps: 26 } }],
		['concurrency', { loop: { messageConcurrency: 'drop' } }],
		['overflow guard in the gap', { session: { overflowGuardTokens: 500 } }],
		['http MCP url', { mcp: { servers: [{ name: 'x', url: 'http://example.com' }] } }],
		[
			'five blocks',
			{ blocks: Array.from({ length: 5 }, (_, i) => ({ label: `b${i}`, description: '' })) },
		],
		['time zone', { timezone: 'Mars/Olympus' }],
		['daily cap', { limits: { dailyCapUsd: -1 } }],
	])('rejects an out-of-bounds %s', (_, patch) => {
		expect(AgentDefinitionV1.safeParse({ ...minimal, ...patch }).success).toBe(false)
	})

	it('accepts the bounds and a disabled overflow guard', () => {
		const def = parseDefinition({
			...minimal,
			loop: { maxSteps: 25 },
			session: { overflowGuardTokens: 0 },
			timezone: 'America/New_York',
		})
		expect(def.loop.maxSteps).toBe(25)
		expect(def.session.overflowGuardTokens).toBe(0)
	})

	it('requires fewer recent tokens than the compaction trigger', () => {
		const result = AgentDefinitionV1.safeParse({
			...minimal,
			session: { compactAfterTokens: 10_000, keepRecentTokens: 10_000 },
		})
		expect(result.success).toBe(false)
		expect(result.error?.issues[0]?.path).toEqual(['session', 'keepRecentTokens'])
	})

	it.each(WITHHELD_KEYS)('rejects the withheld key %s at the top level and in model', (key) => {
		expect(AgentDefinitionV1.safeParse({ ...minimal, [key]: 'x' }).success).toBe(false)
		expect(
			AgentDefinitionV1.safeParse({ ...minimal, model: { ...minimal.model, [key]: 'x' } }).success,
		).toBe(false)
	})
})

describe('assistant template', () => {
	it('resolves with no overrides and round-trips', () => {
		const def = resolve(assistantTemplate)
		expect(parseDefinition(JSON.parse(JSON.stringify(def)))).toEqual(def)
		expect([...capabilitiesOf(def)].sort()).toEqual([...assistantTemplate.requires].sort())
		expect(assistantTemplate.requires.every((c) => liveCapabilities().has(c))).toBe(true)
	})

	it('applies overrides by deep merge', () => {
		const def = resolve(assistantTemplate, { name: 'Mine', tools: { webSearch: false } })
		expect(def.name).toBe('Mine')
		expect(def.tools).toMatchObject({ webSearch: false, webFetch: true })
		expect(def.model.id).toBe(assistantTemplate.definition.model.id)
	})

	it('throws a ZodError when the merged result is invalid', () => {
		expect(() => resolve(assistantTemplate, { model: { id: 'nope' as '@cf/x' } })).toThrow(ZodError)
	})
})

describe('resolve locks', () => {
	const voice: TemplateDefinition = {
		id: 'voice',
		version: 1,
		requires: ['chat', 'voice'],
		definition: { ...minimal, voice: { enabled: true } },
		locked: ['/voice/enabled'],
	}

	it('rejects changing a locked path, directly or by replacing its parent', () => {
		expect(() => resolve(voice, { voice: { enabled: false } })).toThrow(LockedOverrideError)
		expect(() => resolve(voice, { voice: { enabled: false, plainSpeech: false } })).toThrow(
			/\/voice\/enabled/,
		)
	})

	it('allows other overrides and echoing the locked value', () => {
		expect(resolve(voice, { voice: { enabled: true, plainSpeech: false } }).voice.plainSpeech).toBe(
			false,
		)
	})
})

describe('effectiveEffort', () => {
	const catalog: Parameters<typeof effectiveEffort>[1] = [
		{ id: '@cf/openai/gpt-oss-120b', efforts: ['low', 'medium', 'high'] },
		{ id: '@cf/deepseek-ai/deepseek-v4.1-flash-1214', efforts: ['none', 'low', 'high', 'max'] },
		{ id: '@cf/zai-org/glm', efforts: ['none'] },
		{ id: '@cf/google/gemma-4-26b-a4b-it', efforts: [] },
	]
	const def = (
		id: string,
		reasoningEffort: Parameters<typeof effectiveEffort>[0]['model']['reasoningEffort'],
	) => ({ model: { id, reasoningEffort } })

	it('returns the chosen effort when the model takes it', () => {
		expect(effectiveEffort(def('@cf/openai/gpt-oss-120b', 'high'), catalog)).toBe('high')
		expect(effectiveEffort(def('@cf/deepseek-ai/deepseek-v4.1-flash-1214', 'none'), catalog)).toBe(
			'none',
		)
	})

	it('sends the lowest real level when nothing the model takes was chosen', () => {
		expect(effectiveEffort(def('@cf/openai/gpt-oss-120b', 'provider-default'), catalog)).toBe('low')
		expect(effectiveEffort(def('@cf/openai/gpt-oss-120b', 'max'), catalog)).toBe('low')
		expect(
			effectiveEffort(def('@cf/deepseek-ai/deepseek-v4.1-flash-1214', 'provider-default'), catalog),
		).toBe('low')
	})

	it('never reports "none" for a model whose effort is unknown or unsettable (L1)', () => {
		for (const id of [
			'@cf/unknown/model',
			'@cf/google/gemma-4-26b-a4b-it',
			'@cf/zai-org/glm',
			'@cf/deepseek-ai/deepseek-v4.1-flash-1214',
		]) {
			for (const effort of ['provider-default', 'minimal', 'xhigh'] as const) {
				expect(effectiveEffort(def(id, effort), catalog)).not.toBe('none')
			}
		}
		expect(effectiveEffort(def('@cf/unknown/model', 'none'), catalog)).toBe('provider-default')
		expect(effectiveEffort(def('@cf/google/gemma-4-26b-a4b-it', 'high'), catalog)).toBe(
			'provider-default',
		)
	})
})

describe('JSON Schema', () => {
	it('matches the committed files (run `bun run schema` in packages/definition)', () => {
		expect(agentDefinitionJsonSchema('output')).toEqual(outputSchemaFile)
		expect(agentDefinitionJsonSchema('input')).toEqual(inputSchemaFile)
	})

	it('makes defaulted fields optional for input and required for output', () => {
		const input = agentDefinitionJsonSchema('input')
		const output = agentDefinitionJsonSchema('output')
		expect(input.required).toEqual(['name', 'model', 'instructions'])
		expect(output.required).toContain('voice')
		expect(output.additionalProperties).toBe(false)
	})
})
