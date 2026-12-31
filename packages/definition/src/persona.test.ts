import { describe, expect, it } from 'vitest'
import { PERSONA_COLORS, resolvePersona } from './persona'
import { AgentDefinitionV1 } from './schema'

describe('persona', () => {
	it('defaults a saved definition without one to automatic', () => {
		const definition = AgentDefinitionV1.parse({
			name: 'a',
			instructions: 'b',
			model: { id: '@cf/test/model' },
		})
		expect(definition.persona).toEqual({ color: 'auto' })
	})

	it('picks the same colour for an agent every time', () => {
		const first = resolvePersona({ choice: { color: 'auto' }, agentId: 'agent-1' })
		expect(resolvePersona({ agentId: 'agent-1' })).toEqual(first)
	})

	it('spreads agents over the colours', () => {
		const looks = Array.from({ length: 60 }, (_, i) => resolvePersona({ agentId: `agent-${i}` }))
		expect(new Set(looks.map((l) => l.color))).toEqual(new Set(PERSONA_COLORS.slice(1)))
	})

	it('keeps a chosen colour', () => {
		expect(resolvePersona({ choice: { color: 'rose' }, agentId: 'agent-1' }).color).toBe('rose')
	})
})
