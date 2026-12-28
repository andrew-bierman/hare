import { AgentDefinitionV1 } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { isSetupStepSatisfied, setupStepSummary } from '../src/lib/setup-steps'

const baseDef = () =>
	AgentDefinitionV1.parse({
		name: 'Test Agent',
		model: { id: '@cf/google/gemma-4-26b-a4b-it' },
		instructions: 'Be helpful.',
	})

describe('setup steps', () => {
	it('should mark add-mcp-server satisfied only when a server exists', () => {
		const empty = baseDef()
		expect(isSetupStepSatisfied('add-mcp-server', empty)).toBe(false)

		const configured = AgentDefinitionV1.parse({
			...empty,
			mcp: { servers: [{ name: 'github', url: 'https://mcp.example.com/mcp' }] },
		})
		expect(isSetupStepSatisfied('add-mcp-server', configured)).toBe(true)
	})

	it('should mark enable-voice satisfied only when voice is enabled', () => {
		const enabled = baseDef()
		expect(enabled.voice.enabled).toBe(true)
		expect(isSetupStepSatisfied('enable-voice', enabled)).toBe(true)

		const disabled = AgentDefinitionV1.parse({
			...enabled,
			voice: { ...enabled.voice, enabled: false },
		})
		expect(isSetupStepSatisfied('enable-voice', disabled)).toBe(false)
	})

	it('should mark fill-block:<label> satisfied only when the named block has non-empty content', () => {
		expect(isSetupStepSatisfied('fill-block:product', baseDef())).toBe(false)

		const blank = AgentDefinitionV1.parse({
			...baseDef(),
			blocks: [{ label: 'product', description: 'Product info', initial: '   \n\t  ' }],
		})
		expect(isSetupStepSatisfied('fill-block:product', blank)).toBe(false)

		const filled = AgentDefinitionV1.parse({
			...baseDef(),
			blocks: [{ label: 'product', description: 'Product info', initial: 'Acme Cloud FAQ' }],
		})
		expect(isSetupStepSatisfied('fill-block:product', filled)).toBe(true)
	})

	it('should treat unknown steps as unsatisfied', () => {
		expect(isSetupStepSatisfied('unknown-step', baseDef())).toBe(false)
	})

	it('should summarize progress and only report allDone when every step is satisfied', () => {
		const empty = baseDef()
		expect(setupStepSummary([], empty)).toMatchObject({ doneCount: 0, total: 0, allDone: false })

		const partial = setupStepSummary(['enable-voice', 'add-mcp-server'], empty)
		expect(partial.doneCount).toBe(1)
		expect(partial.total).toBe(2)
		expect(partial.allDone).toBe(false)

		const complete = AgentDefinitionV1.parse({
			...empty,
			mcp: { servers: [{ name: 'docs', url: 'https://docs.example.com/mcp' }] },
		})
		const summary = setupStepSummary(['enable-voice', 'add-mcp-server'], complete)
		expect(summary.doneCount).toBe(2)
		expect(summary.total).toBe(2)
		expect(summary.allDone).toBe(true)
	})
})
