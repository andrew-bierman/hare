import { describe, expect, it } from 'vitest'
import { buildModelLabelMap, modelLabel } from '../src/lib/model-labels'

describe('buildModelLabelMap', () => {
	it('returns an empty map for undefined or empty lists', () => {
		expect(buildModelLabelMap(undefined).size).toBe(0)
		expect(buildModelLabelMap([]).size).toBe(0)
	})

	it('indexes labels by model id', () => {
		const map = buildModelLabelMap([
			{ id: 'provider-a/model-one', label: 'Model One' },
			{ id: 'provider-b/model-two', label: 'Model Two' },
		])
		expect(map.get('provider-a/model-one')).toBe('Model One')
		expect(map.get('provider-b/model-two')).toBe('Model Two')
		expect(map.get('missing')).toBeUndefined()
	})
})

describe('modelLabel', () => {
	const labels = buildModelLabelMap([{ id: 'provider/known-model', label: 'Known Model' }])

	it('returns the catalog label when present', () => {
		expect(modelLabel(labels, 'provider/known-model')).toBe('Known Model')
	})

	it('keeps the whole id when the model is not in the catalog', () => {
		expect(modelLabel(labels, 'custom/vendor/my-model')).toBe('custom/vendor/my-model')
	})

	it('returns No model for null or undefined', () => {
		expect(modelLabel(labels, null)).toBe('No model')
		expect(modelLabel(labels, undefined)).toBe('No model')
	})
})
