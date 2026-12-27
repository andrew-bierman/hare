import { describe, expect, it } from 'vitest'
import exampleFile from '../schema/settings-spec.example.json'
import {
	buildSettingsSpec,
	controlForNumber,
	controlForOptions,
	parseDefinition,
	SETTINGS_CONTROLS,
} from './index'
import {
	defaultDefinition,
	fakeCatalog,
	fakeOrgAgents,
	sent,
	settingsSpecExample,
} from './settings-spec.example'

const build = (overrides: Partial<Parameters<typeof buildSettingsSpec>[0]> = {}) =>
	buildSettingsSpec({
		definition: defaultDefinition,
		canEdit: true,
		sent,
		catalog: fakeCatalog,
		orgAgents: fakeOrgAgents,
		orgTimezone: 'America/New_York',
		...overrides,
	})

interface Option {
	value: string
	label: string
	detail: string | null
}

/** Every option set an element can show, including the per-model sets of a dependent picker. */
function optionSets(element: { props: Record<string, unknown> }): Option[][] {
	const { props } = element
	const sets: Option[][] = []
	if (Array.isArray(props.options)) sets.push(props.options as Option[])
	const optionsBy = props.optionsBy as { options?: Record<string, Option[]> } | undefined
	for (const options of Object.values(optionsBy?.options ?? {})) sets.push(options)
	const composite = props.composite as { options?: Option[] } | undefined
	if (composite?.options) sets.push(composite.options)
	return sets
}

const fieldsOf = (spec: ReturnType<typeof build>) =>
	Object.entries(spec.elements).filter(
		([, element]) => !['Form', 'Page', 'Section', 'Notice'].includes(element.type),
	)

describe('buildSettingsSpec', () => {
	it('builds a valid flat json-render spec with every page in order', () => {
		const spec = build()

		expect(spec.root).toBe('settings')
		const root = spec.elements[spec.root]
		expect(root?.type).toBe('Form')
		expect(root?.props).toMatchObject({ title: 'Settings', canEdit: true })
		expect(((root?.props.pages ?? []) as { title: string }[]).map((p) => p.title)).toEqual([
			'Basics',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
			'Sub-agents',
			'Schedules',
		])

		// Every child id referenced anywhere in the spec exists.
		for (const element of Object.values(spec.elements)) {
			for (const childId of element.children ?? []) {
				expect(spec.elements[childId]).toBeDefined()
			}
		}

		expect(root?.children).toEqual([
			'page-basics',
			'page-chat',
			'page-tools',
			'page-voice',
			'page-mcp',
			'page-sub-agents',
			'page-schedules',
		])
		expect(root?.children?.map((id) => spec.elements[id]?.props.title)).toEqual([
			'Basics',
			'Chat',
			'Tools',
			'Voice',
			'MCP',
			'Sub-agents',
			'Schedules',
		])
	})

	it('marks Basics as always visible and rare settings as advanced', () => {
		const spec = build()
		expect(spec.elements['page-basics']?.props.basics).toBe(true)
		expect(spec.elements['page-chat']?.props.basics).toBe(false)
		expect(spec.elements['section-basics-agent']?.props.advanced).toBe(false)
		expect(spec.elements['section-basics-sampling']?.props.advanced).toBe(true)
		expect(spec.elements['section-chat-tracing']?.props.advanced).toBe(true)
	})

	it('binds each field to its definition path and disables it without edit rights', () => {
		const spec = build({ canEdit: false })
		expect(spec.elements['tools.webSearch']).toMatchObject({
			type: 'Toggle',
			props: {
				value: { $bindState: '/definition/tools/webSearch' },
				disabled: true,
			},
		})
		expect(spec.elements['model.id']?.props.disabled).toBe(true)
		expect(spec.elements.name?.props.disabled).toBe(true)
	})

	it('offers the four concurrency options with their labels', () => {
		const concurrency = build().elements['loop.messageConcurrency']
		expect(concurrency?.type).toBe('Picker')
		const options = concurrency?.props.options as Option[]
		expect(options).toHaveLength(4)
		expect(options.find((o) => o.value === 'queue')?.label).toBe('Queue: answer each in turn')
	})

	it('shows a tool group as one off/ask/always control over its boolean and approval mode', () => {
		const webSearch = build().elements['tools.webSearch']
		expect(webSearch?.type).toBe('Toggle')
		expect(webSearch?.props.control).toBe('segmented')
		expect(webSearch?.props.composite).toMatchObject({
			modePath: '/definition/tools/approval/webSearch',
		})
		expect(
			(webSearch?.props.composite as { options: Option[] }).options.map((o) => o.value),
		).toEqual(['off', 'always', 'ask'])
	})

	it('scales and steps numbers the way the form shows them', () => {
		expect(build().elements['model.requestTimeoutMs']).toMatchObject({
			type: 'Stepper',
			props: { scale: 1000, step: 5, integer: true, min: 10_000, max: 300_000 },
		})
		expect(build().elements['model.sampling.temperature']?.props).toMatchObject({
			nullable: true,
			placeholder: 'provider default',
		})
	})

	it('lists the org agents as sub-agent choices by name', () => {
		const subAgents = build().elements['subAgents.agents']
		const itemFields = subAgents?.props.itemFields as Array<{
			key: string
			kind: string
			options?: string[]
			optionLabels?: Record<string, string>
		}>
		const agentId = itemFields.find((field) => field.key === 'agentId')
		expect(agentId?.kind).toBe('choice')
		expect(agentId?.options).toEqual(['agent_b', 'agent_c'])
		expect(agentId?.optionLabels).toEqual({ agent_b: 'Researcher', agent_c: 'Notes' })
	})

	it('adds one editor per context block, and no section without blocks', () => {
		const withBlocks = build({
			definition: parseDefinition({
				name: 'A',
				model: { id: '@cf/google/gemma-4-26b-a4b-it' },
				instructions: 'Be helpful.',
				blocks: [{ label: 'role', description: 'Who the agent is', initial: 'A helper' }],
			}),
		})
		expect(withBlocks.elements['blocks.0.initial']).toMatchObject({
			type: 'TextField',
			props: {
				control: 'editor',
				label: 'role',
				value: { $bindState: '/definition/blocks/0/initial' },
			},
		})
		expect(withBlocks.elements['section-chat-blocks']).toBeDefined()
		expect(build().elements['section-chat-blocks']).toBeUndefined()
	})

	it('appends a "(not offered)" option when a saved model id is missing from the catalog', () => {
		const def = parseDefinition({
			name: 'A',
			model: { id: '@cf/legacy/old-model' },
			instructions: 'Be helpful.',
		})
		const options = build({ definition: def }).elements['model.id']?.props.options as Option[]
		expect(options.at(-1)).toMatchObject({
			value: '@cf/legacy/old-model',
			label: '@cf/legacy/old-model (not offered)',
		})
	})

	it('adds a Notice as the first root child when the caller cannot edit', () => {
		const spec = build({ canEdit: false })
		const firstChildId = spec.elements.settings?.children?.[0]
		expect(firstChildId).toBeDefined()
		expect(spec.elements[firstChildId as string]).toEqual({
			type: 'Notice',
			props: {
				text: 'Only owners and admins can change these settings.',
				tone: 'info',
			},
		})
	})

	it('matches the settings spec snapshot', () => {
		expect(build()).toMatchSnapshot()
	})

	it('matches the committed example the SwiftUI tests render (bun run schema)', () => {
		expect(exampleFile).toEqual(settingsSpecExample())
	})
})

describe('control hints', () => {
	it('picks a segmented control for two or three options, cards for four to eight, a combobox beyond', () => {
		expect(controlForOptions(1)).toBe('segmented')
		expect(controlForOptions(3)).toBe('segmented')
		expect(controlForOptions(4)).toBe('radio-cards')
		expect(controlForOptions(8)).toBe('radio-cards')
		expect(controlForOptions(9)).toBe('combobox')
	})

	it('sliders a bounded number with at most a hundred steps and steps everything else', () => {
		const bounded = { min: 0, max: 100, step: 1, scale: 1, nullable: false }
		expect(controlForNumber(bounded)).toBe('slider')
		expect(controlForNumber({ ...bounded, max: 101 })).toBe('stepper')
		expect(controlForNumber({ ...bounded, nullable: true })).toBe('stepper')
		expect(controlForNumber({ ...bounded, min: null })).toBe('stepper')
		// A millisecond field shown in seconds: 290 shown seconds in steps of 5.
		expect(
			controlForNumber({ min: 10_000, max: 300_000, step: 5, scale: 1000, nullable: false }),
		).toBe('slider')
	})

	it('gives every field the control its kind calls for', () => {
		const spec = build()
		expect(spec.elements['model.id']?.props.control).toBe('combobox')
		expect(spec.elements['voice.tts.model']?.props.control).toBe('combobox')
		expect(spec.elements['limits.capMode']?.props.control).toBe('segmented')
		expect(spec.elements['session.trigger']?.props.control).toBe('segmented')
		expect(spec.elements['model.reasoningEffort']?.props.control).toBe('radio-cards')
		expect(spec.elements['loop.messageConcurrency']?.props.control).toBe('radio-cards')
		expect(spec.elements['model.sessionAffinity']?.props.control).toBe('switch')
		expect(spec.elements['loop.maxSteps']?.props.control).toBe('slider')
		expect(spec.elements['model.sampling.temperature']?.props.control).toBe('stepper')
		expect(spec.elements.instructions?.props.control).toBe('editor')
		expect(spec.elements.responseSchema?.props.control).toBe('editor')
		expect(spec.elements.name?.props.control).toBe('text')
		expect(spec.elements['mcp.servers']?.props.control).toBe('list')
	})

	it('never leaves a field without a control from the catalog', () => {
		for (const [id, element] of fieldsOf(build())) {
			expect(SETTINGS_CONTROLS, `${id} has no control`).toContain(element.props.control)
		}
	})

	it('uses radio cards once a dependent picker can show more than three options', () => {
		const spec = build({
			catalog: {
				...fakeCatalog,
				chat: fakeCatalog.chat.map((model) => ({
					...model,
					efforts: ['none', 'minimal', 'low', 'medium', 'high'],
				})),
			},
		})
		expect(spec.elements['model.reasoningEffort']?.props.control).toBe('radio-cards')
	})

	it('keeps segmented labels short enough that a phone never overflows', () => {
		for (const [id, element] of fieldsOf(build())) {
			if (element.props.control !== 'segmented') continue
			for (const options of optionSets(element)) {
				for (const option of options) {
					expect(option.label.length, `${id}: "${option.label}"`).toBeLessThanOrEqual(16)
				}
			}
		}
	})

	it('shows an effective value wherever enforcement differs from the stored value', () => {
		const spec = build()
		expect(spec.elements['model.reasoningEffort']?.props.effective).toEqual({
			kind: 'effort',
			modelPath: 'model.id',
		})
		expect(spec.elements['limits.dailyCapUsd']?.props.effective).toEqual({ kind: 'capReset' })
		expect(spec.elements['limits.eventHardCeilingUsd']?.props.effective).toEqual({
			kind: 'eventCeiling',
		})
		expect(spec.elements['section-basics-sampling']?.props.effective).toEqual({ kind: 'sampling' })
		expect(spec.elements['section-chat-tracing']?.props.effective).toEqual({ kind: 'tracing' })
		expect(spec.elements.name?.props.effective).toBeNull()
	})

	it('gives consequential switches a helper line', () => {
		const spec = build()
		expect(spec.elements['tools.webSearch']?.props.helper).toBe('Each search is charged.')
		expect(spec.elements['tracing.content']?.props.helper).toMatch(/trusted collector/)
		expect(spec.elements['memory.enabled']?.props.helper).toBeNull()
	})
})
