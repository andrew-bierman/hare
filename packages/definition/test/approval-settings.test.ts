import { describe, expect, it } from 'vitest'
import {
	TOOL_APPROVAL_GROUPS,
	type AgentDefinition,
	agentDefinitionJsonSchema,
	buildSettingsSpec,
	parseDefinition,
} from '../src/index'
import { defaultDefinition, fakeCatalog, sent } from '../src/settings-spec.example'

const APPROVAL_LABELS: Record<(typeof TOOL_APPROVAL_GROUPS)[number], string> = {
	webSearch: 'Web search approval',
	webFetch: 'Web fetch approval',
	reminders: 'Reminders approval',
	historySearch: 'History search approval',
	workspace: 'Workspace approval',
}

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
		| Array<{ value: string; label: string; detail: string | null }>
		| undefined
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

	it('offers exactly the approval modes in the AgentDefinitionV1 schema', () => {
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
			const options = optionsOf(spec, group)
			expect(options?.map((option) => option.value)).toEqual(approvalProps[group]?.enum)
			for (const option of options ?? []) {
				expect(option.detail).toBeNull()
				expect(option.label.length).toBeGreaterThan(0)
			}
		}
	})

	it('round-trips each schema-listed mode through the definition state', () => {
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

		for (const mode of approvalProps.webSearch?.enum ?? []) {
			const definition = parseDefinition({
				name: 'A',
				model: { id: defaultDefinition.model.id },
				instructions: 'Be helpful.',
				tools: {
					approval: Object.fromEntries(
						TOOL_APPROVAL_GROUPS.map((group) => [group, mode]),
					),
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

	it('disables approval pickers when the viewer cannot edit', () => {
		const spec = build(defaultDefinition, false)

		for (const group of TOOL_APPROVAL_GROUPS) {
			const element = spec.elements[`tools.approval.${group}`]
			expect(element?.type).toBe('Picker')
			expect(element?.props.disabled).toBe(true)
			expect(element?.props.value).toEqual({
				$bindState: `/definition/tools/approval/${group}`,
			})
		}
	})
})
