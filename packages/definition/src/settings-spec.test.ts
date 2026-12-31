import { describe, expect, it } from 'vitest'
import exampleFile from '../schema/settings-spec.example.json'
import {
	byokModels,
	BROWSER_ENGINE_HINT,
	BROWSER_ENGINE_LABELS,
	SETTINGS_LAYOUT,
	buildSettingsSpec,
	parseDefinition,
} from './index'
import { defaultDefinition, fakeCatalog, sent, settingsSpecExample } from './settings-spec.example'

describe('buildSettingsSpec', () => {
	it('offers own-key models beside the catalog, takes typed ids, and resets the speaker with the voice model', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
			byokProviders: { activeProviders: new Set(['openai']), unifiedGateways: new Set() },
			byokModels: byokModels({
				activeProviders: new Set(['openai']),
				listed: new Map([
					['anthropic', { chat: [{ id: 'anthropic/new-model', label: 'New model' }] }],
				]),
			}),
		})
		const option = (path: string, value: string) =>
			(spec.elements[path]?.props.options as { value: string }[]).find((o) => o.value === value)
		expect(option('voice.stt.model', 'openai/whisper-1')).toEqual({
			value: 'openai/whisper-1',
			label: 'whisper-1',
			detail: "Runs on your organization's own OpenAI key",
		})
		expect(option('model.id', 'anthropic/new-model')).toMatchObject({
			detail: 'Needs an active Anthropic key for this organization',
		})
		for (const path of ['model.id', 'model.fallbackId', 'voice.tts.model', 'voice.stt.model'])
			expect(spec.elements[path]?.props.custom).toMatchObject({ placeholder: 'provider/model' })
		expect(spec.elements['voice.tts.model']?.props.resets).toMatchObject({
			path: '/definition/voice/tts/speaker',
			options: { 'openai/tts-1': expect.arrayContaining(['alloy', 'nova']) },
		})
		expect(spec.elements['voice.tts.speaker']?.props).toMatchObject({
			textWhenUnlisted: true,
			optionsBy: {
				options: {
					'openai/tts-1': expect.arrayContaining([expect.objectContaining({ value: 'nova' })]),
				},
			},
		})
	})

	it('builds a valid flat json-render spec with 5 pages in order', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})

		expect(spec.root).toBe('settings')
		const root = spec.elements[spec.root]
		expect(root?.type).toBe('Form')
		expect(root?.props).toMatchObject({ title: 'Settings', canEdit: true })
		expect(((root?.props.pages ?? []) as { title: string }[]).map((p) => p.title)).toEqual([
			'Model',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
		])

		// Every child id referenced anywhere in the spec exists.
		for (const element of Object.values(spec.elements)) {
			for (const childId of element.children ?? []) {
				expect(spec.elements[childId]).toBeDefined()
			}
		}

		expect(root?.children).toEqual([
			'page-model',
			'page-chat',
			'page-tools',
			'page-voice',
			'page-mcp',
		])
		expect(root?.children?.map((id) => spec.elements[id]?.props.title)).toEqual([
			'Model',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
		])

		expect(spec.elements['tools.webSearch']).toMatchObject({
			type: 'Toggle',
			props: {
				value: { $bindState: '/definition/tools/webSearch' },
				disabled: false,
			},
		})

		const concurrency = spec.elements['loop.messageConcurrency']
		expect(concurrency?.type).toBe('Picker')
		const concurrencyOptions = concurrency?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(concurrencyOptions).toHaveLength(4)
		expect(concurrencyOptions.find((o) => o.value === 'queue')?.label).toBe(
			'Queue: answer each in turn',
		)

		expect(spec.elements['model.requestTimeoutMs']).toMatchObject({
			type: 'Stepper',
			props: { scale: 1000, step: 5, integer: true },
		})

		expect(spec.elements['loop.maxSteps']).toMatchObject({
			type: 'Stepper',
			props: { min: 1, max: 200, scale: 1, step: 1, integer: true, label: 'Steps per turn' },
		})
		expect(spec.elements['loop.maxSteps']?.props.hint).toContain('1–200')

		expect(spec.elements['loop.stallTimeoutMs']).toMatchObject({
			type: 'Stepper',
			props: {
				min: 10_000,
				max: 1_800_000,
				scale: 1000,
				step: 5,
				integer: true,
				label: 'Stall timeout (seconds)',
			},
		})
		expect(spec.elements['loop.stallTimeoutMs']?.props.hint).toContain('10–1800 seconds')

		expect(spec.elements['loop.sendReasoning']).toMatchObject({
			type: 'Toggle',
			props: {
				label: 'Send reasoning',
				hint: "Stream the model's thinking to the chat while it works.",
				value: { $bindState: '/definition/loop/sendReasoning' },
				disabled: false,
			},
		})
		expect(spec.state.definition.loop.sendReasoning).toBe(true)

		expect(spec.elements['session.mediaEviction']).toMatchObject({
			type: 'Toggle',
			props: {
				label: 'Media eviction',
				value: { $bindState: '/definition/session/mediaEviction' },
				disabled: false,
			},
		})

		const mcpServers = spec.elements['mcp.servers']
		expect(mcpServers?.type).toBe('ListEditor')
		const itemFields = mcpServers?.props.itemFields as Array<{
			key: string
			kind: string
			options?: string[]
		}>
		expect(itemFields.map((f) => f.key)).toContain('name')
		expect(itemFields.map((f) => f.key)).toContain('url')
		expect(itemFields.find((f) => f.key === 'transport')).toEqual({
			key: 'transport',
			label: 'Transport',
			kind: 'choice',
			options: ['auto', 'sse', 'streamable-http'],
		})

		expect(spec.elements['mcp.connectTimeoutMs']).toMatchObject({
			type: 'Stepper',
			props: {
				min: 0,
				max: 15_000,
				scale: 1000,
				step: 1,
				integer: true,
				label: 'Connect timeout (seconds)',
				value: { $bindState: '/definition/mcp/connectTimeoutMs' },
				disabled: false,
			},
		})
		expect(spec.elements['mcp.connectTimeoutMs']?.props.hint).toContain('0–15 seconds')

		expect(spec.elements['voice.keyterms']).toMatchObject({
			type: 'ListEditor',
			props: {
				label: 'Key terms',
				value: { $bindState: '/definition/voice/keyterms' },
				disabled: false,
				maxItems: 100,
				itemKind: 'string',
				minLength: 1,
				maxLength: 50,
			},
		})
		expect(spec.elements['voice.keyterms']?.props.hint).toContain(
			'Up to 100 terms, 1–50 characters each',
		)
		expect(spec.state.definition.voice.keyterms).toEqual([])

		expect(spec.elements['model.sampling.stopSequences']).toMatchObject({
			type: 'ListEditor',
			props: {
				label: 'Stop sequences',
				value: { $bindState: '/definition/model/sampling/stopSequences' },
				disabled: false,
				maxItems: 4,
				itemKind: 'string',
				minLength: 1,
				maxLength: 64,
			},
		})
		expect(spec.elements['model.sampling.stopSequences']?.props.hint).toContain(
			'Up to 4 entries, 1–64 characters each',
		)
		expect(spec.state.definition.model.sampling.stopSequences).toEqual([])

		expect(spec.elements.blocks).toMatchObject({
			type: 'ListEditor',
			props: {
				label: 'Context blocks',
				value: { $bindState: '/definition/blocks' },
				disabled: false,
				maxItems: 4,
				itemFields: [
					{ key: 'label', label: 'Label', kind: 'text' },
					{ key: 'description', label: 'Description', kind: 'text' },
					{ key: 'maxTokens', label: 'Max tokens', kind: 'text' },
					{ key: 'writable', label: 'Writable', kind: 'toggle' },
					{ key: 'initial', label: 'Initial', kind: 'text' },
				],
			},
		})
		expect(spec.elements.blocks?.props.hint).toContain('Up to 4 blocks')
		expect(spec.state.definition.blocks).toEqual([])
	})

	it('exposes schedules.* as native controls with the effective time zone stated', () => {
		const build = (overrides: { timezone: string; schedules?: { enabled: boolean } }) =>
			buildSettingsSpec({
				definition: parseDefinition({ ...defaultDefinition, ...overrides }),
				canEdit: true,
				sent,
				catalog: fakeCatalog,
				orgTimezone: 'UTC',
			})
		const spec = build({ timezone: 'Europe/London' })
		const section = spec.elements['section-tools-1']
		expect(section).toMatchObject({ type: 'Section', props: { title: 'Scheduled tasks' } })
		expect(spec.elements['page-tools']?.children).toContain('section-tools-1')
		expect(section?.children).toEqual([
			'schedules.enabled',
			'schedules.maxPerAgent',
			'schedules.minIntervalMinutes',
		])
		expect(section?.props.footer).toContain("agent's time zone (Europe/London)")
		expect(spec.elements['schedules.enabled']).toMatchObject({
			type: 'Toggle',
			props: {
				label: 'Scheduled tasks',
				value: { $bindState: '/definition/schedules/enabled' },
				disabled: false,
			},
		})
		expect(spec.elements['schedules.maxPerAgent']).toMatchObject({
			type: 'Stepper',
			props: {
				label: 'Max schedules per agent',
				value: { $bindState: '/definition/schedules/maxPerAgent' },
				min: 1,
				max: 50,
				integer: true,
			},
		})
		expect(spec.elements['schedules.minIntervalMinutes']).toMatchObject({
			type: 'Stepper',
			props: {
				label: 'Minimum interval (minutes)',
				value: { $bindState: '/definition/schedules/minIntervalMinutes' },
				min: 1,
				max: 60,
				integer: true,
			},
		})
		expect(spec.state.definition.schedules).toEqual({
			enabled: true,
			maxPerAgent: 10,
			minIntervalMinutes: 5,
		})

		const off = build({ timezone: 'Europe/London', schedules: { enabled: false } })
		expect(off.elements['section-tools-1']?.props.footer).toContain('Scheduled tasks are off')
		expect(off.state.definition.schedules.enabled).toBe(false)
	})

	it('offers the browser engine as a picker right after the browser toggle', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		expect(spec.elements['tools.browserEngine']).toEqual({
			type: 'Picker',
			props: {
				label: 'Browser engine',
				hint: BROWSER_ENGINE_HINT,
				disabled: false,
				value: { $bindState: '/definition/tools/browserEngine' },
				options: [
					{ value: 'chromium', label: BROWSER_ENGINE_LABELS.chromium, detail: null },
					{ value: 'kitesurf', label: BROWSER_ENGINE_LABELS.kitesurf, detail: null },
				],
			},
		})
		const fields = spec.elements['section-tools-0']?.children ?? []
		expect(fields[fields.indexOf('tools.browser') + 1]).toBe('tools.browserEngine')
	})

	it('enforces model.sampling.stopSequences length and count limits', () => {
		const withStopSequences = (stopSequences: string[]) =>
			parseDefinition({
				name: 'A',
				model: { id: defaultDefinition.model.id, sampling: { stopSequences } },
				instructions: 'Be helpful.',
			})
		expect(withStopSequences(['END', 'STOP']).model.sampling.stopSequences).toEqual(['END', 'STOP'])
		expect(() => withStopSequences([''])).toThrow()
		expect(() => withStopSequences(['x'.repeat(65)])).toThrow()
		expect(() => withStopSequences(Array.from({ length: 5 }, (_, i) => `stop-${i}`))).toThrow()
		expect(
			withStopSequences(Array.from({ length: 4 }, (_, i) => `stop-${i}`)).model.sampling
				.stopSequences,
		).toHaveLength(4)
	})

	it('enforces voice.keyterms length and count limits', () => {
		const withKeyterms = (keyterms: string[]) =>
			parseDefinition({
				name: 'A',
				model: { id: defaultDefinition.model.id },
				instructions: 'Be helpful.',
				voice: { keyterms },
			})
		expect(withKeyterms(['Hare', 'Nova-3']).voice.keyterms).toEqual(['Hare', 'Nova-3'])
		expect(() => withKeyterms([''])).toThrow()
		expect(() => withKeyterms(['x'.repeat(51)])).toThrow()
		expect(() => withKeyterms(Array.from({ length: 101 }, (_, i) => `term-${i}`))).toThrow()
		expect(
			withKeyterms(Array.from({ length: 100 }, (_, i) => `term-${i}`)).voice.keyterms,
		).toHaveLength(100)
	})

	it('enforces context block bounds and reserved labels', () => {
		const withBlocks = (
			blocks: Array<{
				label: string
				description: string
				maxTokens?: number
				writable?: boolean
				initial?: string
			}>,
		) =>
			parseDefinition({
				name: 'A',
				model: { id: defaultDefinition.model.id },
				instructions: 'Be helpful.',
				blocks,
			})
		const parsed = withBlocks([{ label: 'notes', description: 'Notes' }])
		expect(parsed.blocks[0]).toEqual({
			label: 'notes',
			description: 'Notes',
			maxTokens: 1000,
			writable: true,
			initial: '',
		})
		expect(
			withBlocks(Array.from({ length: 4 }, (_, i) => ({ label: `block_${i}`, description: '' })))
				.blocks,
		).toHaveLength(4)
		expect(() => withBlocks([{ label: 'role', description: '' }])).toThrow(/reserved/)
		expect(() => withBlocks([{ label: 'memory', description: '' }])).toThrow(/reserved/)
		expect(() =>
			withBlocks(Array.from({ length: 5 }, (_, i) => ({ label: `block_${i}`, description: '' }))),
		).toThrow()
		expect(() => withBlocks([{ label: 'Notes', description: '' }])).toThrow()
		expect(() => withBlocks([{ label: 'notes', description: 'x'.repeat(201) }])).toThrow()
		expect(() => withBlocks([{ label: 'notes', description: '', maxTokens: 99 }])).toThrow()
		expect(() => withBlocks([{ label: 'notes', description: '', maxTokens: 8001 }])).toThrow()
		expect(() =>
			withBlocks([{ label: 'notes', description: '', initial: 'x'.repeat(8001) }]),
		).toThrow()
	})

	it('appends a "(not offered)" option when a saved model id is missing from the catalog', () => {
		const def = parseDefinition({
			name: 'A',
			model: { id: '@cf/legacy/old-model' },
			instructions: 'Be helpful.',
		})
		const spec = buildSettingsSpec({
			definition: def,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		const options = spec.elements['model.id']?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(options.at(-1)).toEqual({
			value: '@cf/legacy/old-model',
			label: '@cf/legacy/old-model (not offered)',
			detail: null,
		})
	})

	it('shows an AI Gateway custom provider model with its price, and says why an unpriced one is not offered', () => {
		const custom = {
			id: 'custom-minimax/abab6.5s-chat',
			label: 'MiniMax · abab6.5s-chat',
			price: { input: 300_000, output: 1_200_000 },
			contextWindow: null,
			efforts: [],
			voices: [],
			deprecationDate: null,
		}
		const def = parseDefinition({
			name: 'A',
			model: { id: 'custom-minimax/abab6.5s-chat', fallbackId: 'custom-minimax/unpriced' },
			instructions: 'Be helpful.',
		})
		const spec = buildSettingsSpec({
			definition: def,
			canEdit: true,
			sent,
			catalog: { ...fakeCatalog, chat: [...fakeCatalog.chat, custom] },
			orgTimezone: 'UTC',
		})
		const options = spec.elements['model.id']?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(options.find((o) => o.value === custom.id)).toEqual({
			value: 'custom-minimax/abab6.5s-chat',
			label: 'MiniMax · abab6.5s-chat',
			detail: '$0.30 in · $1.20 out per M tokens · AI Gateway custom provider',
		})
		const fallback = spec.elements['model.fallbackId']?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(fallback.at(-1)).toEqual({
			value: 'custom-minimax/unpriced',
			label: 'custom-minimax/unpriced (not offered)',
			detail: 'No AI Gateway pricing rule for this model',
		})
	})

	it('treats an unpriced custom model as a valid BYOK custom model when the org has an active matching key', () => {
		const def = parseDefinition({
			name: 'A',
			model: { id: 'custom-minimax/unpriced', fallbackId: 'custom-minimax/unpriced-fb' },
			instructions: 'Be helpful.',
		})
		const spec = buildSettingsSpec({
			definition: def,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
			byokProviders: { activeProviders: new Set(['minimax']), unifiedGateways: new Set() },
		})
		const options = spec.elements['model.id']?.props.options as Array<{
			value: string
			label: string
			detail: string | null
		}>
		expect(options.at(-1)).toEqual({
			value: 'custom-minimax/unpriced',
			label: 'custom-minimax/unpriced',
			detail: 'BYOK custom model',
		})
	})

	it('adds a Notice as the first root child and disables fields when canEdit is false', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: false,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		const firstChildId = spec.elements.settings?.children?.[0]
		expect(firstChildId).toBeDefined()
		expect(spec.elements[firstChildId as string]).toEqual({
			type: 'Notice',
			props: {
				text: 'Only owners and admins can change these settings.',
				tone: 'info',
			},
		})
		expect(spec.elements['tools.webSearch']?.props.disabled).toBe(true)
		expect(spec.elements['model.id']?.props.disabled).toBe(true)
		expect(spec.elements.name?.props.disabled).toBe(true)
	})

	it('disables the response schema and caps max output for a model without those capabilities', () => {
		const catalog = {
			...fakeCatalog,
			chat: fakeCatalog.chat.map((m) =>
				m.id === '@cf/google/gemma-4-26b-a4b-it'
					? { ...m, supportsStructuredOutput: false, maxOutputTokens: 4096 }
					: m,
			),
		}
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog,
			orgTimezone: 'UTC',
		})
		expect(spec.elements['responseSchema']?.props.disabled).toBe(true)
		expect(spec.elements['responseSchema']?.props.hint).toMatch(
			/does not support structured output/,
		)
		expect(spec.elements['model.sampling.maxOutputTokens']?.props.max).toBe(4096)
	})

	it('exposes subAgents settings with sibling agent choices and omits non-scalar milestone objects', () => {
		const definition = parseDefinition({
			name: 'Coordinator',
			model: defaultDefinition.model,
			instructions: 'Delegate specialist tasks.',
			subAgents: {
				agents: [
					{
						agentId: 'agent_legacy',
						mode: 'background',
						milestones: { names: ['plan', 'done'], mode: 'narrate' },
					},
				],
				maxConcurrent: 3,
				maxBudgetMs: 900_000,
				noProgressBudgetMs: 300_000,
			},
		})
		const spec = buildSettingsSpec({
			definition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
			availableSubAgents: [
				{ id: 'agent_researcher', name: 'Researcher' },
				{ id: 'agent_reviewer', name: 'Reviewer' },
			],
		})

		const agentsEditor = spec.elements['subAgents.agents']
		expect(agentsEditor).toMatchObject({
			type: 'ListEditor',
			props: {
				maxItems: 20,
				value: { $bindState: '/definition/subAgents/agents' },
				itemFields: [
					{
						key: 'agentId',
						label: 'Agent',
						kind: 'choice',
						options: ['agent_researcher', 'agent_reviewer', 'agent_legacy'],
					},
					{
						key: 'mode',
						label: 'Mode',
						kind: 'choice',
						options: ['wait', 'background'],
					},
				],
			},
		})

		expect(spec.elements['subAgents.maxConcurrent']).toMatchObject({
			type: 'Stepper',
			props: { min: 1, max: 20, step: 1, scale: 1, integer: true },
		})
		expect(spec.elements['subAgents.maxBudgetMs']).toMatchObject({
			type: 'Stepper',
			props: { min: 60_000, max: 86_400_000, step: 5, scale: 60_000, integer: true },
		})
		expect(spec.elements['subAgents.noProgressBudgetMs']).toMatchObject({
			type: 'Stepper',
			props: { min: 0, max: 86_400_000, step: 5, scale: 60_000, integer: true },
		})

		const sectionFooter = spec.elements['section-tools-2']?.props.footer as string
		expect(sectionFooter).toContain('Researcher (agent_researcher)')
		expect(sectionFooter).toContain('Reviewer (agent_reviewer)')
	})

	it('exposes OTLP tracing controls and masks endpoint credentials in the section footer', () => {
		const definition = parseDefinition({
			name: 'Traced',
			model: defaultDefinition.model,
			instructions: 'Trace turns.',
			tracing: {
				enabled: true,
				endpoint: 'https://user:secret@otel.example.com/v1/traces',
				content: true,
			},
		})
		const spec = buildSettingsSpec({
			definition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})

		expect(spec.elements['tracing.enabled']).toMatchObject({
			type: 'Toggle',
			props: { value: { $bindState: '/definition/tracing/enabled' } },
		})
		expect(spec.elements['tracing.endpoint']).toMatchObject({
			type: 'TextField',
			props: { value: { $bindState: '/definition/tracing/endpoint' }, multiline: false },
		})
		expect(spec.elements['tracing.content']).toMatchObject({
			type: 'Toggle',
			props: { value: { $bindState: '/definition/tracing/content' } },
		})

		const footer = spec.elements['section-chat-4']?.props.footer as string
		expect(footer).toContain('On (full content)')
		expect(footer).toContain('https://***:***@otel.example.com/v1/traces')
		expect(footer).not.toContain('secret')

		const disabledSpec = buildSettingsSpec({
			definition: parseDefinition({
				...definition,
				tracing: { enabled: false, endpoint: null, content: false },
			}),
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		expect(disabledSpec.elements['section-chat-4']?.props.footer).toContain(
			'Off (disabled for this agent)',
		)
	})

	it('carries model-dependent recommendations, overflow warnings, and disables reasoning when unsupported', () => {
		const smallCatalog = {
			...fakeCatalog,
			chat: [
				{
					...fakeCatalog.chat[0],
					contextWindow: 32_000,
					maxOutputTokens: 4_096,
					supportsReasoning: false,
					efforts: [],
				},
			],
		}
		const overflowingDef = parseDefinition({
			...defaultDefinition,
			memory: { enabled: true, maxTokens: 8_000 },
			session: {
				compactAfterTokens: 80_000,
				keepRecentTokens: 20_000,
				overflowGuardTokens: 100_000,
			},
			model: {
				...defaultDefinition.model,
				sampling: { maxOutputTokens: 8_192 },
			},
		})
		const spec = buildSettingsSpec({
			definition: overflowingDef,
			canEdit: true,
			sent,
			catalog: smallCatalog,
			orgTimezone: 'UTC',
		})

		expect(spec.elements['memory.maxTokens']?.props).toMatchObject({
			min: 100,
			max: 4_800,
			recommended: 1_000,
		})
		expect(spec.elements['memory.maxTokens']?.props.warning).toContain('4,800 tokens')

		expect(spec.elements['session.compactAfterTokens']?.props).toMatchObject({
			min: 4_000,
			max: 32_000,
			recommended: 20_000,
		})
		expect(spec.elements['session.compactAfterTokens']?.props.warning).toContain('32,000 tokens')

		expect(spec.elements['model.sampling.maxOutputTokens']?.props).toMatchObject({
			min: 64,
			max: 4_096,
			recommended: 4_096,
		})
		expect(spec.elements['model.sampling.maxOutputTokens']?.props.warning).toContain('4,096 tokens')

		expect(spec.elements['model.reasoningEffort']?.props).toMatchObject({
			disabled: true,
			recommended: 'provider-default',
		})
		expect(spec.elements.settings?.props.recommendationsByModel).toBeDefined()
	})

	it('matches the settings spec snapshot', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		expect(spec).toMatchSnapshot()
	})

	it('matches the committed example the SwiftUI tests render (bun run schema)', () => {
		expect(exampleFile).toEqual(settingsSpecExample())
	})

	it('renders every LayoutField without Unknown fallback and only uses supported element types', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
			availableSubAgents: [{ id: 'sub-1', name: 'Helper' }],
		})

		const supportedFieldTypes = new Set([
			'Picker',
			'TextField',
			'Toggle',
			'Stepper',
			'ListEditor',
			'Notice',
		])

		const allFields = SETTINGS_LAYOUT.flatMap((tab) => tab.sections.flatMap((s) => s.fields))
		expect(allFields.length).toBeGreaterThan(0)

		for (const field of allFields) {
			const el = spec.elements[field.path]
			expect(el, `missing element for LayoutField "${field.path}"`).toBeDefined()
			expect(el!.type, `LayoutField "${field.path}" fell back to Unknown`).not.toBe('Unknown')
			expect(
				supportedFieldTypes.has(el!.type),
				`element "${field.path}" has unsupported type "${el!.type}"`,
			).toBe(true)
		}
	})
})
