import { effectiveEventCeilingUsd, VOICE_TURN_INSTRUCTIONS } from '@hare/kit'
import { describe, expect, it } from 'vitest'
import inputSchemaFile from '../schema/agent-definition.v1.input.schema.json'
import outputSchemaFile from '../schema/agent-definition.v1.schema.json'
import apiV1SchemaFile from '../schema/api-v1.schema.json'
import settingsSchemaFile from '../schema/hare-settings-response.schema.json'
import {
	AgentDefinitionV1,
	agentDefinitionJsonSchema,
	apiV1JsonSchema,
	approvalFor,
	BROWSER_ENGINES,
	capabilitiesOf,
	effectiveEffort,
	effectiveFallbackEffort,
	hareSettingsResponse,
	hareSettingsResponseJsonSchema,
	isModelId,
	LockedOverrideError,
	MCP_TRANSPORT_TYPES,
	parseDefinition,
	resolve,
	summaryEffort,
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
			requestTimeoutMs: 120_000,
		})
		expect(def.session).toEqual({
			compaction: { enabled: true },
			compactAfterTokens: 80_000,
			keepRecentTokens: 20_000,
			summaryRoundTokens: 32_000,
			summaryTimeoutMs: 120_000,
			overflowGuardTokens: 100_000,
			mediaEviction: true,
		})
		expect(def.loop).toEqual({
			stallTimeoutMs: 180_000,
			messageConcurrency: 'queue',
			sendReasoning: true,
		})
		expect(def.loop.maxSteps).toBeUndefined()
		expect(def.tools.maxResultChars).toBe(8_000)
		expect(def.tools.approval).toEqual({
			webSearch: 'always',
			webFetch: 'always',
			reminders: 'always',
			historySearch: 'always',
			workspace: 'ask',
			codeExecution: 'ask',
			browser: 'ask',
		})
		expect(def.tools.codeExecution).toBe(false)
		expect(def.tools.browser).toBe(false)
		expect(def.tools.browserEngine).toBe('chromium')
		expect(def.voice).toMatchObject({
			enabled: true,
			stt: { model: '@cf/deepgram/flux' },
			tts: { model: '@cf/deepgram/aura-1', speaker: 'asteria' },
			turnInstructions: VOICE_TURN_INSTRUCTIONS,
		})
		expect(def.voice.live.vad.interruptOnSpeech).toBe(false)
		expect(def.mcp.servers).toEqual([])
		expect(def.subAgents).toEqual({
			agents: [],
			ephemeral: { enabled: true, model: 'inherit', maxDepth: 1 },
			workers: [],
			maxBudgetMs: 1_800_000,
			noProgressBudgetMs: 600_000,
			maxConcurrent: 2,
			threadMaxSpawns: 20,
			threadBudgetUsd: null,
		})
		expect(def.limits).toEqual({
			dailyCapUsd: 5,
			capMode: 'hard',
			eventHardCeilingUsd: null,
		})
		expect(effectiveEventCeilingUsd(def.limits)).toBe(10)
		expect(def.timezone).toBe('UTC')
	})

	it('defaults live barge-in off and accepts explicit opt-in', () => {
		expect(parseDefinition(minimal).voice.live.vad.interruptOnSpeech).toBe(false)
		expect(
			parseDefinition({ ...minimal, voice: { live: { vad: { interruptOnSpeech: true } } } }).voice
				.live.vad.interruptOnSpeech,
		).toBe(true)
	})

	it('defaults voiceInterruptOnSpeech to false for older settings responses', () => {
		const parsed = hareSettingsResponse.parse({
			models: [],
			catalog: {
				source: 'seed',
				fetchedAt: 0,
				lastError: null,
				lastAttemptAt: null,
			},
			ttsModels: [],
			sttModels: [],
			agent: {
				id: 'ag_1',
				versionId: 'ver_1',
				versionNumber: 1,
				model: '@cf/google/gemma-4-26b-a4b-it',
				fallbackModel: '@cf/google/gemma-4-26b-a4b-it',
				effort: 'provider-default',
				fallbackEffort: 'provider-default',
				requestTimeoutMs: 120_000,
				messageConcurrency: 'queue',
			},
		})
		expect(parsed.agent?.voiceInterruptOnSpeech).toBe(false)
	})

	it('keeps defaults inside a partially stored section', () => {
		const def = parseDefinition({ ...minimal, voice: { enabled: true, tts: { speaker: 'luna' } } })
		expect(def.voice.tts).toEqual({ model: '@cf/deepgram/aura-1', speaker: 'luna' })
		expect(def.voice.plainSpeech).toBe(true)
	})

	it('keeps defaults inside subAgents entries and budgets', () => {
		const def = parseDefinition({
			...minimal,
			subAgents: { agents: [{ agentId: 'ag_1' }], noProgressBudgetMs: 0 },
		})
		expect(def.subAgents).toEqual({
			agents: [{ agentId: 'ag_1', mode: 'wait' }],
			ephemeral: { enabled: true, model: 'inherit', maxDepth: 1 },
			workers: [],
			maxBudgetMs: 1_800_000,
			noProgressBudgetMs: 0,
			maxConcurrent: 2,
			threadMaxSpawns: 20,
			threadBudgetUsd: null,
		})
	})

	it('defaults sub-agent milestones mode to narrate and accepts both modes', () => {
		const defaults = parseDefinition({
			...minimal,
			subAgents: {
				agents: [
					{ agentId: 'ag_1', mode: 'background', milestones: { names: ['plan', 'report'] } },
				],
			},
		})
		expect(defaults.subAgents.agents[0]?.milestones).toEqual({
			names: ['plan', 'report'],
			mode: 'narrate',
		})
		for (const mode of ['narrate', 'react'] as const) {
			const def = parseDefinition({
				...minimal,
				subAgents: {
					agents: [{ agentId: 'ag_1', mode: 'background', milestones: { names: ['plan'], mode } }],
				},
			})
			expect(def.subAgents.agents[0]?.milestones).toEqual({ names: ['plan'], mode })
		}
	})

	it('leaves sub-agent milestones off when omitted or names are empty', () => {
		const omitted = parseDefinition({ ...minimal, subAgents: { agents: [{ agentId: 'ag_1' }] } })
		expect(omitted.subAgents.agents[0]).toEqual({ agentId: 'ag_1', mode: 'wait' })
		expect(omitted.subAgents.agents[0]?.milestones).toBeUndefined()
		const empty = parseDefinition({
			...minimal,
			subAgents: { agents: [{ agentId: 'ag_1', milestones: { names: [] } }] },
		})
		expect(empty.subAgents.agents[0]?.milestones).toEqual({ names: [], mode: 'narrate' })
	})

	it('accepts 20 sub-agent milestone names and rejects 21', () => {
		const names = Array.from({ length: 20 }, (_, i) => `m${i}`)
		const def = parseDefinition({
			...minimal,
			subAgents: { agents: [{ agentId: 'ag_1', milestones: { names } }] },
		})
		expect(def.subAgents.agents[0]?.milestones?.names).toEqual(names)
		expect(
			AgentDefinitionV1.safeParse({
				...minimal,
				subAgents: {
					agents: [{ agentId: 'ag_1', milestones: { names: [...names, 'm20'] } }],
				},
			}).success,
		).toBe(false)
	})

	it.each([
		['model id', { model: { id: 'gpt-4o' } }],
		['effort', { model: { id: '@cf/a/b', reasoningEffort: 'turbo' } }],
		['maxSteps above max', { loop: { maxSteps: 201 } }],
		['maxSteps below min', { loop: { maxSteps: 0 } }],
		['stallTimeoutMs below min', { loop: { stallTimeoutMs: 9_999 } }],
		['stallTimeoutMs above max', { loop: { stallTimeoutMs: 1_800_001 } }],
		['concurrency', { loop: { messageConcurrency: 'drop' } }],
		['overflow guard in the gap', { session: { overflowGuardTokens: 500 } }],
		['http MCP url', { mcp: { servers: [{ name: 'x', url: 'http://example.com' }] } }],
		['tool approval mode', { tools: { approval: { webSearch: 'never' } } }],
		[
			'mcp approval mode',
			{ mcp: { servers: [{ name: 'x', url: 'https://example.com', approval: 'maybe' }] } },
		],
		['sub-agent mode', { subAgents: { agents: [{ agentId: 'ag_1', mode: 'sync' }] } }],
		['sub-agent empty id', { subAgents: { agents: [{ agentId: '' }] } }],
		[
			'twenty-one sub-agents',
			{ subAgents: { agents: Array.from({ length: 21 }, (_, i) => ({ agentId: `ag_${i}` })) } },
		],
		['sub-agent maxBudgetMs below min', { subAgents: { maxBudgetMs: 30_000 } }],
		['sub-agent maxBudgetMs above max', { subAgents: { maxBudgetMs: 90_000_000 } }],
		['sub-agent noProgressBudgetMs in the gap', { subAgents: { noProgressBudgetMs: 30_000 } }],
		['sub-agent maxConcurrent below min', { subAgents: { maxConcurrent: 0 } }],
		['sub-agent maxConcurrent above max', { subAgents: { maxConcurrent: 21 } }],
		['sub-agent unknown field', { subAgents: { extra: true } }],
		[
			'sub-agent entry unknown field',
			{ subAgents: { agents: [{ agentId: 'ag_1', extra: true }] } },
		],
		[
			'sub-agent milestone unknown field',
			{
				subAgents: {
					agents: [{ agentId: 'ag_1', milestones: { names: ['plan'], extra: true } }],
				},
			},
		],
		[
			'sub-agent milestone mode',
			{
				subAgents: {
					agents: [{ agentId: 'ag_1', milestones: { names: ['plan'], mode: 'silent' } }],
				},
			},
		],
		[
			'sub-agent empty milestone name',
			{ subAgents: { agents: [{ agentId: 'ag_1', milestones: { names: [''] } }] } },
		],
		[
			'sub-agent missing milestone names',
			{ subAgents: { agents: [{ agentId: 'ag_1', milestones: { mode: 'react' } }] } },
		],
		[
			'sub-agent non-string milestone name',
			{ subAgents: { agents: [{ agentId: 'ag_1', milestones: { names: [1] } }] } },
		],
		[
			'five blocks',
			{ blocks: Array.from({ length: 5 }, (_, i) => ({ label: `b${i}`, description: '' })) },
		],
		['time zone', { timezone: 'Mars/Olympus' }],
		['daily cap', { limits: { dailyCapUsd: -1 } }],
		['cap mode', { limits: { capMode: 'always_free' } }],
		['event hard ceiling', { limits: { eventHardCeilingUsd: -1 } }],
	])('rejects an out-of-bounds %s', (_, patch) => {
		expect(AgentDefinitionV1.safeParse({ ...minimal, ...patch }).success).toBe(false)
	})

	it('defaults mcp.servers[].transport to auto and accepts each transport type', () => {
		expect(MCP_TRANSPORT_TYPES).toEqual(['auto', 'sse', 'streamable-http'])
		const def = parseDefinition({
			...minimal,
			mcp: { servers: [{ name: 'x', url: 'https://example.com/mcp' }] },
		})
		expect(def.mcp.servers[0]?.transport).toBe('auto')
		for (const transport of MCP_TRANSPORT_TYPES) {
			const parsed = parseDefinition({
				...minimal,
				mcp: { servers: [{ name: 'x', url: 'https://example.com/mcp', transport }] },
			})
			expect(parsed.mcp.servers[0]?.transport).toBe(transport)
		}
		expect(
			AgentDefinitionV1.safeParse({
				...minimal,
				mcp: { servers: [{ name: 'x', url: 'https://example.com/mcp', transport: 'stdio' }] },
			}).success,
		).toBe(false)
	})

	it('accepts the upper loop bounds and a disabled overflow guard', () => {
		const def = parseDefinition({
			...minimal,
			loop: { maxSteps: 200, stallTimeoutMs: 1_800_000 },
			session: { overflowGuardTokens: 0 },
			timezone: 'America/New_York',
		})
		expect(def.loop.maxSteps).toBe(200)
		expect(def.loop.stallTimeoutMs).toBe(1_800_000)
		expect(def.session.overflowGuardTokens).toBe(0)
	})

	it('accepts the lower loop bounds', () => {
		const def = parseDefinition({
			...minimal,
			loop: { maxSteps: 1, stallTimeoutMs: 10_000 },
		})
		expect(def.loop.maxSteps).toBe(1)
		expect(def.loop.stallTimeoutMs).toBe(10_000)
	})

	it('defaults loop.sendReasoning to true and accepts explicit false', () => {
		expect(parseDefinition(minimal).loop.sendReasoning).toBe(true)
		expect(parseDefinition({ ...minimal, loop: { sendReasoning: false } }).loop.sendReasoning).toBe(
			false,
		)
		expect(
			AgentDefinitionV1.safeParse({ ...minimal, loop: { sendReasoning: 'yes' } }).success,
		).toBe(false)
	})

	it('defaults tools.browserEngine to chromium and accepts only the known engines', () => {
		// A definition saved with the browser on before the engine existed keeps Chromium.
		const older = parseDefinition({ ...minimal, tools: { browser: true } })
		expect(older.tools).toMatchObject({ browser: true, browserEngine: 'chromium' })
		expect(BROWSER_ENGINES).toEqual(['chromium', 'kitesurf'])
		for (const browserEngine of BROWSER_ENGINES) {
			const def = parseDefinition({ ...minimal, tools: { browser: true, browserEngine } })
			expect(def.tools.browserEngine).toBe(browserEngine)
		}
		const unknown = AgentDefinitionV1.safeParse({
			...minimal,
			tools: { browserEngine: 'firefox' },
		})
		expect(unknown.success).toBe(false)
		expect(unknown.error?.issues[0]?.path).toEqual(['tools', 'browserEngine'])
	})

	it('defaults session.mediaEviction to true and accepts explicit false', () => {
		expect(parseDefinition(minimal).session.mediaEviction).toBe(true)
		expect(
			parseDefinition({ ...minimal, session: { mediaEviction: false } }).session.mediaEviction,
		).toBe(false)
		expect(
			AgentDefinitionV1.safeParse({ ...minimal, session: { mediaEviction: 'yes' } }).success,
		).toBe(false)
	})

	it('accepts Workers AI and gateway model ids only', () => {
		for (const id of [
			'@cf/google/gemma-4-26b-a4b-it',
			'@hf/meta/llama-3.1-8b',
			'anthropic/claude-sonnet-4-5',
			'openai/gpt-4o',
			'google/gemini-2.5-pro',
			'openai/gpt-5:free',
			// A customer's own gateway names its upstream models with more segments.
			'openrouter/anthropic/claude-sonnet-4',
			'openrouter/meta-llama/llama-3.3-70b-instruct:free',
			'litellm/bedrock/anthropic.claude-3-5-sonnet-20240620-v1:0',
		]) {
			expect(isModelId(id), id).toBe(true)
			expect(AgentDefinitionV1.safeParse({ ...minimal, model: { id } }).success, id).toBe(true)
		}
		for (const id of [
			'gpt-4o',
			'default',
			'dynamic/my-route',
			'@other/vendor/model',
			'@cf/only-one',
			'dynamic/my/route',
			'a/b/c/d/e/f',
			'a//b',
			'a/b/',
			'a/',
			'/b',
			'',
		]) {
			expect(isModelId(id), id).toBe(false)
			expect(AgentDefinitionV1.safeParse({ ...minimal, model: { id } }).success, id).toBe(false)
		}
	})

	it('accepts soft_events cap mode and computes the effective event ceiling', () => {
		const def = parseDefinition({
			...minimal,
			limits: { dailyCapUsd: 4, capMode: 'soft_events', eventHardCeilingUsd: 12 },
		})
		expect(def.limits).toEqual({
			dailyCapUsd: 4,
			capMode: 'soft_events',
			eventHardCeilingUsd: 12,
		})
		expect(effectiveEventCeilingUsd(def.limits)).toBe(12)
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

describe('effectiveFallbackEffort', () => {
	const catalog: Parameters<typeof effectiveFallbackEffort>[1] = [
		{ id: '@cf/openai/gpt-oss-120b', efforts: ['low', 'medium', 'high'] },
		{ id: '@cf/deepseek-ai/deepseek-v4.1-flash-1214', efforts: ['none', 'low', 'high', 'max'] },
		{ id: '@cf/google/gemma-4-26b-a4b-it', efforts: [] },
	]
	const def = (
		id: string,
		fallbackId: string,
		reasoningEffort: Parameters<typeof effectiveFallbackEffort>[0]['model']['reasoningEffort'],
	) => ({ model: { id, fallbackId, reasoningEffort } })

	it('caps fallback effort above medium to medium when supported, or lowest supported otherwise', () => {
		expect(
			effectiveFallbackEffort(
				def('@cf/deepseek-ai/deepseek-v4.1-flash-1214', '@cf/openai/gpt-oss-120b', 'max'),
				catalog,
			),
		).toBe('medium')
		expect(
			effectiveFallbackEffort(
				def('@cf/openai/gpt-oss-120b', '@cf/deepseek-ai/deepseek-v4.1-flash-1214', 'high'),
				catalog,
			),
		).toBe('low')
	})

	it('preserves low, medium, none, and same-model efforts without capping', () => {
		expect(
			effectiveFallbackEffort(
				def('@cf/deepseek-ai/deepseek-v4.1-flash-1214', '@cf/openai/gpt-oss-120b', 'low'),
				catalog,
			),
		).toBe('low')
		expect(
			effectiveFallbackEffort(
				def('@cf/openai/gpt-oss-120b', '@cf/deepseek-ai/deepseek-v4.1-flash-1214', 'none'),
				catalog,
			),
		).toBe('none')
		expect(
			effectiveFallbackEffort(
				def(
					'@cf/deepseek-ai/deepseek-v4.1-flash-1214',
					'@cf/deepseek-ai/deepseek-v4.1-flash-1214',
					'max',
				),
				catalog,
			),
		).toBe('max')
	})
})

describe('summaryEffort', () => {
	it('turns reasoning off where the model takes "none", whatever the agent chose', () => {
		expect(summaryEffort({ id: 'm', efforts: ['none', 'low', 'high'] })).toBe('none')
		expect(summaryEffort({ id: 'm', efforts: ['none'] })).toBe('none')
	})

	it('sends the lowest level to a model that always reasons', () => {
		expect(summaryEffort({ id: 'm', efforts: ['low', 'medium', 'high', 'max'] })).toBe('low')
	})

	it('sends nothing to a model that lists no efforts', () => {
		expect(summaryEffort({ id: 'm', efforts: [] })).toBe('provider-default')
	})
})

describe('approvalFor', () => {
	it('maps built-in tool groups and respects disabled toggles', () => {
		const def = parseDefinition({
			...minimal,
			tools: {
				webSearch: true,
				webFetch: false,
				reminders: true,
				historySearch: true,
				workspace: true,
				browser: true,
				approval: {
					webSearch: 'ask',
					webFetch: 'always',
					reminders: 'always',
					historySearch: 'ask',
					workspace: 'ask',
				},
			},
		})
		expect(approvalFor({ def, toolName: 'web_search' })).toBe('ask')
		expect(approvalFor({ def, toolName: 'web_fetch' })).toBe('never')
		expect(approvalFor({ def, toolName: 'schedule_reminder' })).toBe('always')
		expect(approvalFor({ def, toolName: 'list_reminders' })).toBe('always')
		expect(approvalFor({ def, toolName: 'cancel_reminder' })).toBe('always')
		expect(approvalFor({ def, toolName: 'search_history' })).toBe('ask')
		expect(approvalFor({ def, toolName: 'write' })).toBe('ask')
		expect(approvalFor({ def, toolName: 'read' })).toBe('ask')
		expect(approvalFor({ def, toolName: 'browser' })).toBe('ask')
		expect(approvalFor({ def, toolName: 'search_tools' })).toBe('always')
		expect(approvalFor({ def, toolName: 'call_tool' })).toBe('always')
	})

	it('keeps the browser off until its toggle is on', () => {
		const off = parseDefinition({ ...minimal, tools: { approval: { browser: 'always' } } })
		expect(approvalFor({ def: off, toolName: 'browser' })).toBe('never')
		const on = parseDefinition({ ...minimal, tools: { browser: true } })
		expect(approvalFor({ def: on, toolName: 'browser' })).toBe('ask')
	})

	it('does not turn the browser on when only an engine is set', () => {
		for (const browserEngine of BROWSER_ENGINES) {
			const def = parseDefinition({ ...minimal, tools: { browserEngine } })
			expect(def.tools.browser).toBe(false)
			expect(approvalFor({ def, toolName: 'browser' })).toBe('never')
			expect(capabilitiesOf(def).has('browser')).toBe(false)
		}
	})

	it('resolves MCP server approval modes and annotations', () => {
		const def = parseDefinition({
			...minimal,
			mcp: {
				servers: [
					{ name: 'auto-srv', url: 'https://a.example.com/mcp' },
					{ name: 'ask-srv', url: 'https://b.example.com/mcp', approval: 'ask' },
					{ name: 'always-srv', url: 'https://c.example.com/mcp', approval: 'always' },
					{ name: 'never-srv', url: 'https://d.example.com/mcp', approval: 'never' },
				],
			},
		})
		// Default is auto: unannotated or destructive tools ask; readOnly or non-destructive run.
		expect(def.mcp.servers[0]?.approval).toBe('auto')
		expect(approvalFor({ def, toolName: 'tool_autosrv_op' })).toBe('ask')
		expect(
			approvalFor({
				def,
				toolName: 'tool_autosrv_op',
				mcpAnnotations: { destructiveHint: true },
			}),
		).toBe('ask')
		expect(
			approvalFor({
				def,
				toolName: 'tool_autosrv_op',
				mcpAnnotations: { readOnlyHint: true },
			}),
		).toBe('always')
		expect(
			approvalFor({
				def,
				toolName: 'tool_autosrv_op',
				mcpAnnotations: { destructiveHint: false },
			}),
		).toBe('always')

		// Explicit server overrides
		expect(
			approvalFor({
				def,
				toolName: 'tool_asksrv_read',
				mcpAnnotations: { readOnlyHint: true },
			}),
		).toBe('ask')
		expect(
			approvalFor({
				def,
				toolName: 'tool_alwayssrv_delete',
				mcpAnnotations: { destructiveHint: true },
			}),
		).toBe('always')
		expect(approvalFor({ def, toolName: 'tool_neversrv_read' })).toBe('never')
		// Explicit mcpServerId works even when tool name differs
		expect(
			approvalFor({
				def,
				toolName: 'custom',
				mcpServerId: 'never-srv',
			}),
		).toBe('never')
	})
})

describe('JSON Schema', () => {
	it('matches the committed files (run `bun run schema` in packages/definition)', () => {
		expect(agentDefinitionJsonSchema('output')).toEqual(outputSchemaFile)
		expect(agentDefinitionJsonSchema('input')).toEqual(inputSchemaFile)
		expect(hareSettingsResponseJsonSchema()).toEqual(settingsSchemaFile)
		expect(apiV1JsonSchema()).toEqual(apiV1SchemaFile)
		expect(agentDefinitionJsonSchema('input')).toBe(agentDefinitionJsonSchema('input'))
		expect(agentDefinitionJsonSchema('output')).toBe(agentDefinitionJsonSchema('output'))
		expect(hareSettingsResponseJsonSchema()).toBe(hareSettingsResponseJsonSchema())
		expect(apiV1JsonSchema()).toBe(apiV1JsonSchema())
	})

	it('makes defaulted fields optional for input and required for output', () => {
		const input = agentDefinitionJsonSchema('input')
		const output = agentDefinitionJsonSchema('output')
		expect(input.required).toEqual(['name', 'model', 'instructions'])
		expect(output.required).toContain('voice')
		expect(output.additionalProperties).toBe(false)
	})

	it('publishes mcp.servers[].transport with its enum, default, and requiredness', () => {
		interface ServerItemSchema {
			properties: Record<string, unknown>
			required: string[]
		}
		interface DefinitionSchemaShape {
			properties: {
				mcp: { properties: { servers: { items: ServerItemSchema } } }
			}
		}
		const input = agentDefinitionJsonSchema('input') as unknown as DefinitionSchemaShape
		const output = agentDefinitionJsonSchema('output') as unknown as DefinitionSchemaShape
		for (const schema of [input, output]) {
			const item = schema.properties.mcp.properties.servers.items
			expect(item.properties.transport).toEqual({
				default: 'auto',
				type: 'string',
				enum: ['auto', 'sse', 'streamable-http'],
			})
		}
		expect(input.properties.mcp.properties.servers.items.required).toEqual(['name', 'url'])
		expect(output.properties.mcp.properties.servers.items.required).toEqual([
			'name',
			'url',
			'transport',
			'approval',
			'elicitation',
		])
	})

	it('reads a saved copy of a retired live voice default as the current one, and keeps any other value', () => {
		const base = { name: 'A', model: { id: '@cf/a/b' }, instructions: 'Hi.' }
		const live = (model: string, delegationInstructions: string) =>
			AgentDefinitionV1.parse({
				...base,
				voice: { live: { model, dual: { delegationInstructions } } },
			}).voice.live
		const current = AgentDefinitionV1.parse(base).voice.live
		const read = live(
			'google/gemini-2.5-flash-native-audio-preview-12-2025',
			'For complex reasoning, multi-step tasks, or external tools, call delegate_to_think and summarize the result concisely in speech.',
		)
		expect(read).toEqual(current)
		expect(read.model).toBe('google/gemini-live-1')
		const own = live('openai/gpt-realtime', 'Delegate everything.')
		expect(own.model).toBe('openai/gpt-realtime')
		expect(own.dual.delegationInstructions).toBe('Delegate everything.')
	})
})
