import { describe, expect, it } from 'vitest'
import { groupHasProblem, problemMessage, problemNames } from '../src/components/settings-groups'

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
})
