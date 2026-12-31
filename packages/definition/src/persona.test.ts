import { describe, expect, it } from 'vitest'
import {
	DEFAULT_MASCOT_LOOK,
	PERSONA_AUTO_MASCOTS,
	PERSONA_COLORS,
	PERSONA_EXPRESSIONS,
	PERSONA_FINISHES,
	PERSONA_MASCOTS,
	resolvePersona,
} from './persona'
import { AgentDefinitionV1 } from './schema'

describe('persona', () => {
	it('defaults a saved definition without one to automatic', () => {
		const definition = AgentDefinitionV1.parse({
			name: 'a',
			instructions: 'b',
			model: { id: '@cf/test/model' },
		})
		expect(definition.persona).toEqual({
			style: 'orb',
			mascot: 'auto',
			color: 'auto',
			...DEFAULT_MASCOT_LOOK,
		})
	})

	it('picks the same colour for an agent every time', () => {
		const first = resolvePersona({ choice: { color: 'auto' }, agentId: 'agent-1' })
		expect(resolvePersona({ agentId: 'agent-1' })).toEqual(first)
	})

	it('spreads agents over the colours', () => {
		const looks = Array.from({ length: 60 }, (_, i) => resolvePersona({ agentId: `agent-${i}` }))
		expect(new Set(looks.map((l) => l.color))).toEqual(new Set(PERSONA_COLORS.slice(1)))
	})

	it('shows the orb unless the mascot is chosen', () => {
		expect(resolvePersona({ agentId: 'agent-1' }).style).toBe('orb')
		expect(resolvePersona({ choice: { color: 'auto' }, agentId: 'agent-1' }).style).toBe('orb')
		expect(
			resolvePersona({ choice: { style: 'mascot', color: 'auto' }, agentId: 'agent-1' }).style,
		).toBe('mascot')
	})

	it('picks a mascot from the agent id and keeps a chosen one', () => {
		const auto = resolvePersona({ agentId: 'agent-1' }).mascot
		expect(PERSONA_AUTO_MASCOTS).toContain(auto)
		expect(resolvePersona({ agentId: 'agent-1' }).mascot).toBe(auto)
		expect(
			resolvePersona({ choice: { mascot: 'owl', color: 'auto' }, agentId: 'agent-1' }).mascot,
		).toBe('owl')
	})

	it('keeps a chosen colour', () => {
		expect(resolvePersona({ choice: { color: 'rose' }, agentId: 'agent-1' }).color).toBe('rose')
	})

	it('offers every shape and state of the library, in every finish', () => {
		expect(new Set(PERSONA_MASCOTS).size).toBe(123)
		expect(new Set(PERSONA_EXPRESSIONS).size).toBe(64)
		expect(PERSONA_FINISHES).toHaveLength(7)
	})

	it('takes any hex colour for a mascot and nothing else', () => {
		const parse = (persona: object) =>
			AgentDefinitionV1.safeParse({
				name: 'a',
				instructions: 'b',
				model: { id: '@cf/test/model' },
				persona,
			}).success
		expect(parse({ mascotColor: '#123abc', eyeColor: '#ffffff', finish: 'clay' })).toBe(true)
		expect(parse({ mascotColor: 'own', eyeColor: 'default' })).toBe(true)
		expect(parse({ mascotColor: 'red' })).toBe(false)
		expect(parse({ eyeColor: 'url(x)' })).toBe(false)
		expect(parse({ depth: 15 })).toBe(false)
		expect(parse({ mascot: 'dragon', expression: 'coding' })).toBe(true)
	})
})
