import { parseDefinition } from '@hare/definition'
import { describe, expect, it } from 'vitest'
import {
	customizedCount,
	groupHasProblem,
	problemMessage,
	problemNames,
} from '../src/lib/settings-groups'

describe('settings group problems', () => {
	it('lists only invalid form fields', () => {
		expect(
			problemNames({
				name: { isValid: true },
				'blocks[0].label': { isValid: false },
				'model.sampling.temperature': { isValid: false },
			}),
		).toEqual(['blocks[0].label', 'model.sampling.temperature'])
		expect(problemNames({ name: { isValid: true }, missing: undefined })).toEqual([])
	})

	it('finds the first error message on a field or inside its list rows', () => {
		const fieldMeta = {
			'blocks[0].label': { errors: ['Label is too long'] },
			'schedules.maxPerAgent': { errors: ['Too many schedules'] },
			'empty.list': { errors: [] },
		}
		expect(problemMessage({ fieldMeta, name: 'blocks' })).toBe('Label is too long')
		expect(problemMessage({ fieldMeta, name: 'blocks[0]' })).toBe('Label is too long')
		expect(problemMessage({ fieldMeta, name: 'schedules' })).toBe('Too many schedules')
		expect(problemMessage({ fieldMeta, name: 'empty' })).toBeNull()
		expect(problemMessage({ fieldMeta, name: 'block' })).toBeNull()
		expect(problemMessage({ fieldMeta: {}, name: 'name' })).toBeNull()
	})

	it('matches only fields that belong to the advanced group', () => {
		expect(
			groupHasProblem({
				group: 'model',
				problems: ['model.sampling.stopSequences[1]'],
			}),
		).toBe(true)
		expect(
			groupHasProblem({
				group: 'schedules',
				problems: ['schedules.maxPerAgent'],
			}),
		).toBe(true)
		expect(groupHasProblem({ group: 'voice', problems: ['model.sampling.temperature'] })).toBe(
			false,
		)
		expect(groupHasProblem({ group: 'model', problems: [] })).toBe(false)
	})

	it('counts customized fields across primitive and nested object settings accurately', () => {
		const defaults = parseDefinition({
			name: 'A',
			model: { id: '@cf/google/gemma-4-26b-a4b-it' },
			instructions: 'Hi',
		})
		expect(customizedCount({ definition: defaults, group: 'model' })).toBe(0)
		expect(customizedCount({ definition: defaults, group: 'spending' })).toBe(0)

		const customized = parseDefinition({
			name: 'A',
			model: {
				id: '@cf/google/gemma-4-26b-a4b-it',
				sampling: { temperature: 0.4, stopSequences: ['END'] },
			},
			instructions: 'Hi',
			limits: { capMode: 'soft_events' },
		})
		expect(customizedCount({ definition: customized, group: 'model' })).toBe(2)
		expect(customizedCount({ definition: customized, group: 'spending' })).toBe(1)
	})
})
