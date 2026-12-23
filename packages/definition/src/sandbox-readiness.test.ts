// `tools.sandbox` stays out of the definition until something executes it; a toggle that does nothing would
// be an untruthful setting. The gates to pass first are in docs/revamp/07-sandbox-readiness.md.
import { describe, expect, it } from 'vitest'
import {
	AgentDefinitionV1,
	agentDefinitionJsonSchema,
	buildSettingsSpec,
	capabilitiesOf,
	LIVE_CAPABILITIES,
	liveCapabilities,
	parseDefinition,
	TOOL_APPROVAL_GROUPS,
} from './index'
import { defaultDefinition, fakeCatalog, sent } from './settings-spec.example'

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
}

describe('tools.sandbox readiness', () => {
	it.each([
		['a toggle', { sandbox: true }],
		['a disabled toggle', { sandbox: false }],
		['an approval mode', { approval: { sandbox: 'ask' } }],
	])('should reject %s instead of storing a setting nothing runs', (_name, tools) => {
		const result = AgentDefinitionV1.safeParse({ ...minimal, tools })
		expect(result.success).toBe(false)
		expect(result.error?.issues[0]).toMatchObject({
			code: 'unrecognized_keys',
			keys: ['sandbox'],
		})
	})

	it('should publish no sandbox property to native clients', () => {
		for (const io of ['input', 'output'] as const) {
			const schema = agentDefinitionJsonSchema(io) as unknown as {
				properties: { tools: { properties: Record<string, unknown> } }
			}
			expect(Object.keys(schema.properties.tools.properties)).not.toContain('sandbox')
		}
		expect(TOOL_APPROVAL_GROUPS).not.toContain('sandbox')
	})

	it('should show no sandbox control in the settings spec', () => {
		const spec = buildSettingsSpec({
			definition: defaultDefinition,
			canEdit: true,
			sent,
			catalog: fakeCatalog,
			orgTimezone: 'UTC',
		})
		expect(Object.keys(spec.elements).filter((key) => /sandbox/i.test(key))).toEqual([])
	})

	it('should keep the containers capability dark, even when an env flag asks for it', () => {
		expect(LIVE_CAPABILITIES.has('containers')).toBe(false)
		expect(liveCapabilities({ containers: true }).has('containers')).toBe(false)
		expect(capabilitiesOf(parseDefinition(minimal)).has('containers')).toBe(false)
	})
})
