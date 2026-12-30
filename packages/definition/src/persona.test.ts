import { describe, expect, it } from 'vitest'
import { PERSONA_COLORS, PERSONA_SHAPES, resolvePersona } from './persona'
import { AgentDefinitionV1 } from './schema'

const AUTO = { shape: 'auto', color: 'auto', temperament: 'auto' } as const

describe('persona', () => {
	it('defaults a saved definition without one to automatic', () => {
		const definition = AgentDefinitionV1.parse({ name: 'a', model: { id: '@cf/test/model' } })
		expect(definition.persona).toEqual(AUTO)
	})

	it('picks the same look for an agent every time', () => {
		const first = resolvePersona({ choice: AUTO, agentId: 'agent-1' })
		expect(resolvePersona({ agentId: 'agent-1' })).toEqual(first)
	})

	it('spreads agents over shapes and colours', () => {
		const looks = Array.from({ length: 60 }, (_, i) => resolvePersona({ agentId: `agent-${i}` }))
		expect(new Set(looks.map((l) => l.shape)).size).toBe(PERSONA_SHAPES.length)
		expect(new Set(looks.map((l) => l.color)).size).toBe(PERSONA_COLORS.length)
	})

	it('keeps a chosen part and fills in the rest', () => {
		const look = resolvePersona({
			choice: { ...AUTO, shape: 'ghost' },
			agentId: 'agent-1',
		})
		expect(look.shape).toBe('ghost')
		expect(PERSONA_COLORS).toContain(look.color)
	})
})
