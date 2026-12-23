import { AgentDefinitionV1, type AgentDefinition, parseDefinition } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import { LOOP_FIELDS } from '../src/lib/agent-loop-settings'
import { validateAgentDefinition } from '../src/lib/agent-settings-validation'
import { scaledNumberInput } from '../src/lib/settings-number'

const minimal = {
	name: 'A',
	model: { id: '@cf/google/gemma-4-26b-a4b-it' },
	instructions: 'Be helpful.',
}

const base = parseDefinition(minimal)
const withLoop = (loop: Partial<Pick<AgentDefinition['loop'], 'maxSteps' | 'stallTimeoutMs'>>) => ({
	...base,
	loop: { ...base.loop, ...loop },
})

const fieldError = (value: AgentDefinition, name: string) =>
	validateAgentDefinition({ value })?.fields[name]

describe('agent settings loop fields', () => {
	it('shows both Conversation fields with the new ranges, units, and defaults', () => {
		expect(LOOP_FIELDS.maxSteps).toMatchObject({
			label: 'Steps per turn',
			hint: 'Model calls and tool rounds, 1–200.',
			min: 1,
			max: 200,
		})

		expect(LOOP_FIELDS.stallTimeoutMs).toMatchObject({
			label: 'Stall timeout (seconds)',
			hint: 'A turn with no progress for 10–1800 seconds is stopped.',
			min: 10_000,
			max: 1_800_000,
			scale: 1000,
		})

		const defaults = parseDefinition(minimal)
		expect(defaults.loop.maxSteps).toBe(20)
		expect(defaults.loop.stallTimeoutMs).toBe(180_000)
	})

	it('passes scaled min/max/step to the number inputs', () => {
		expect(scaledNumberInput(LOOP_FIELDS.maxSteps)).toEqual({ min: 1, max: 200, step: 1 })
		expect(scaledNumberInput(LOOP_FIELDS.stallTimeoutMs)).toEqual({
			min: 10,
			max: 1800,
			step: 5,
		})
	})

	it('accepts steps and stall timeouts above the old 25-step and 300-second limits', () => {
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 26 }) })).toBeUndefined()
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 150 }) })).toBeUndefined()
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 200 }) })).toBeUndefined()

		expect(
			validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 301_000 }) }),
		).toBeUndefined()
		expect(
			validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 600_000 }) }),
		).toBeUndefined()
		expect(
			validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 1_800_000 }) }),
		).toBeUndefined()
	})

	it('accepts the new lower bounds', () => {
		expect(validateAgentDefinition({ value: withLoop({ maxSteps: 1 }) })).toBeUndefined()
		expect(validateAgentDefinition({ value: withLoop({ stallTimeoutMs: 10_000 }) })).toBeUndefined()
	})

	it('rejects steps outside 1–200 with the schema message', () => {
		for (const maxSteps of [0, 201]) {
			const error = fieldError(withLoop({ maxSteps }), 'loop.maxSteps')
			expect(error).toBeDefined()
			const schemaIssue = AgentDefinitionV1.safeParse(withLoop({ maxSteps })).error?.issues[0]
			expect(error).toBe(schemaIssue?.message)
		}
		expect(fieldError(withLoop({ maxSteps: 0 }), 'loop.maxSteps')).toContain('>=1')
		expect(fieldError(withLoop({ maxSteps: 201 }), 'loop.maxSteps')).toContain('<=200')
	})

	it('rejects stall timeouts outside 10_000–1_800_000 ms with the schema message', () => {
		for (const stallTimeoutMs of [9_999, 1_800_001]) {
			const error = fieldError(withLoop({ stallTimeoutMs }), 'loop.stallTimeoutMs')
			expect(error).toBeDefined()
			const schemaIssue = AgentDefinitionV1.safeParse(withLoop({ stallTimeoutMs })).error?.issues[0]
			expect(error).toBe(schemaIssue?.message)
		}
		expect(fieldError(withLoop({ stallTimeoutMs: 9_999 }), 'loop.stallTimeoutMs')).toContain(
			'>=10000',
		)
		expect(fieldError(withLoop({ stallTimeoutMs: 1_800_001 }), 'loop.stallTimeoutMs')).toContain(
			'<=1800000',
		)
	})
})
