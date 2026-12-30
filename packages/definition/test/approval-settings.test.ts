import { describe, expect, it } from 'vitest'
import {
	TOOL_APPROVAL_GROUPS,
	type AgentDefinition,
	agentDefinitionJsonSchema,
	approvalFor,
	buildSettingsSpec,
	parseDefinition,
} from '../src/index'
import { defaultDefinition, fakeCatalog, sent } from '../src/settings-spec.example'

const MODE = {
	off: 'off',
	ask: 'ask',
	always: 'always',
} as const

const APPROVAL_LABELS: Record<(typeof TOOL_APPROVAL_GROUPS)[number], string> = {
	webSearch: 'Web search approval',
	webFetch: 'Web fetch approval',
	reminders: 'Reminders approval',
	historySearch: 'History search approval',
	workspace: 'Workspace approval',
	codeExecution: 'Code execution approval',
	browser: 'Browser approval',
}

const EXPECTED_OPTIONS = [
	{ value: 'off', label: 'Off: hidden from the model', detail: null },
	{ value: 'ask', label: 'Ask: waits for approval before running', detail: null },
	{ value: 'always', label: 'Always: runs without asking', detail: null },
]

function build(definition: AgentDefinition, canEdit = true) {
	return buildSettingsSpec({
		definition,
		canEdit,
		sent,
		catalog: fakeCatalog,
		orgTimezone: 'UTC',
	})
}

function optionsOf(spec: ReturnType<typeof build>, group: (typeof TOOL_APPROVAL_GROUPS)[number]) {
	return spec.elements[`tools.approval.${group}`]?.props.options as
		Array<{ value: string; label: string; detail: string | null }> | undefined
}

function valueAtPath(root: unknown, path: string): unknown {
	let cur: unknown = root
	for (const segment of path.split('/').filter(Boolean)) {
		if (typeof cur !== 'object' || cur === null) return undefined
		cur = (cur as Record<string, unknown>)[segment]
	}
	return cur
}

describe('tools.approval.* settings controls', () => {
	it('emits a Picker for every built-in approval group, bound to its definition state path', () => {
		const spec = build(defaultDefinition)

		const toolsPage = spec.elements['page-tools']
		expect(toolsPage?.type).toBe('Page')
		const toolsSection = spec.elements['section-tools-0']
		expect(toolsSection?.type).toBe('Section')

		for (const group of TOOL_APPROVAL_GROUPS) {
			const path = `tools.approval.${group}`
			const element = spec.elements[path]
			expect(element).toBeDefined()
			expect(element?.type).toBe('Picker')
			expect(element?.props.label).toBe(APPROVAL_LABELS[group])
			expect(element?.props.hint).toBeNull()
			expect(element?.props.value).toEqual({
				$bindState: `/definition/tools/approval/${group}`,
			})
			expect(toolsSection?.children).toContain(path)

			// The existing per-group on/off toggle stays bound to the group switch.
			expect(spec.elements[`tools.${group}`]).toMatchObject({
				type: 'Toggle',
				props: { value: { $bindState: `/definition/tools/${group}` } },
			})
		}
	})

	it('offers Off / Ask / Always with the expected labels for every group', () => {
		const spec = build(defaultDefinition)

		for (const group of TOOL_APPROVAL_GROUPS) {
			expect(optionsOf(spec, group)).toEqual(EXPECTED_OPTIONS)
		}
	})

	it('matches the AgentDefinitionV1 schema enum for tools.approval.*', () => {
		const schema = agentDefinitionJsonSchema('input') as {
			properties: {
				tools: {
					properties: {
						approval: {
							properties: Record<string, { enum?: string[] }>
						}
					}
				}
			}
		}
		const approvalProps = schema.properties.tools.properties.approval.properties
		const spec = build(defaultDefinition)

		expect(Object.keys(approvalProps).sort()).toEqual([...TOOL_APPROVAL_GROUPS].sort())
		for (const group of TOOL_APPROVAL_GROUPS) {
			expect(approvalProps[group]?.enum).toEqual(['off', 'ask', 'always'])
			expect(optionsOf(spec, group)?.map((option) => option.value)).toEqual(
				approvalProps[group]?.enum,
			)
		}
	})

	it('accepts each choice in a definition and exposes it in state at the bound path', () => {
		for (const mode of [MODE.off, MODE.ask, MODE.always]) {
			const definition = parseDefinition({
				name: 'A',
				model: { id: defaultDefinition.model.id },
				instructions: 'Be helpful.',
				tools: {
					approval: Object.fromEntries(TOOL_APPROVAL_GROUPS.map((group) => [group, mode])),
				},
			})
			const spec = build(definition)

			expect(spec.state.definition).toBe(definition)
			for (const group of TOOL_APPROVAL_GROUPS) {
				expect(definition.tools.approval[group]).toBe(mode)
				expect(valueAtPath(spec.state, `definition/tools/approval/${group}`)).toBe(mode)
				expect(optionsOf(spec, group)?.map((option) => option.value)).toContain(mode)
			}
		}
	})

	it('maps Off, Ask, and Always to the effective tool approval decision', () => {
		const toolNames: Record<(typeof TOOL_APPROVAL_GROUPS)[number], string> = {
			webSearch: 'web_search',
			webFetch: 'web_fetch',
			reminders: 'schedule_reminder',
			historySearch: 'search_history',
			workspace: 'read',
			codeExecution: 'execute',
			browser: 'browser',
		}

		for (const group of TOOL_APPROVAL_GROUPS) {
			for (const [mode, expected] of [
				[MODE.off, 'never'],
				[MODE.ask, 'ask'],
				[MODE.always, 'always'],
			] as const) {
				const definition = parseDefinition({
					name: 'A',
					model: { id: defaultDefinition.model.id },
					instructions: 'Be helpful.',
					tools: {
						workspace: true,
						codeExecution: true,
						browser: true,
						approval: { [group]: mode },
					},
				})
				expect(approvalFor({ def: definition, toolName: toolNames[group] })).toBe(expected)
			}

			// The group's own switch still hides its tools regardless of the approval mode.
			const disabled = parseDefinition({
				name: 'A',
				model: { id: defaultDefinition.model.id },
				instructions: 'Be helpful.',
				tools: { [group]: false, approval: { [group]: MODE.always } },
			})
			expect(approvalFor({ def: disabled, toolName: toolNames[group] })).toBe('never')
		}
	})

	it('disables approval pickers but keeps all choices when the viewer cannot edit', () => {
		const spec = build(defaultDefinition, false)

		for (const group of TOOL_APPROVAL_GROUPS) {
			const element = spec.elements[`tools.approval.${group}`]
			expect(element?.type).toBe('Picker')
			expect(element?.props.disabled).toBe(true)
			expect(optionsOf(spec, group)).toEqual(EXPECTED_OPTIONS)
		}
	})

	it('resolves MCP tool approval by exact server id, hyphenated name, and hyphen-stripped prefix', () => {
		const definition = parseDefinition({
			name: 'A',
			model: { id: defaultDefinition.model.id },
			instructions: 'Be helpful.',
			mcp: {
				servers: [
					{ name: 'my-docs', url: 'https://docs.example.com/mcp', approval: 'auto' },
					{ name: 'blocked-srv', url: 'https://blocked.example.com/mcp', approval: 'never' },
					{ name: 'open', url: 'https://open.example.com/mcp', approval: 'always' },
				],
			},
		})

		expect(
			approvalFor({
				def: definition,
				toolName: 'search',
				mcpServerId: 'my-docs',
				mcpAnnotations: { readOnlyHint: true },
			}),
		).toBe('always')
		expect(
			approvalFor({
				def: definition,
				toolName: 'create_doc',
				mcpServerId: 'my-docs',
			}),
		).toBe('ask')
		expect(
			approvalFor({
				def: definition,
				toolName: 'tool_mydocs_read',
				mcpAnnotations: { destructiveHint: false },
			}),
		).toBe('always')
		expect(
			approvalFor({
				def: definition,
				toolName: 'tool_my-docs_write',
			}),
		).toBe('ask')
		expect(
			approvalFor({
				def: definition,
				toolName: 'tool_blockedsrv_ping',
			}),
		).toBe('never')
		expect(
			approvalFor({
				def: definition,
				toolName: 'tool_open_ping',
			}),
		).toBe('always')
		expect(
			approvalFor({
				def: definition,
				toolName: 'tool_unknown_ping',
			}),
		).toBe('always')
	})
})
