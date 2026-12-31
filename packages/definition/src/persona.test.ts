import { describe, expect, it } from 'vitest'
import { PERSONA_COLORS, PERSONA_MASCOTS, resolvePersona } from './persona'
import { AgentDefinitionV1 } from './schema'

describe('persona', () => {
	it('defaults a saved definition without one to automatic', () => {
		const definition = AgentDefinitionV1.parse({
			name: 'a',
			instructions: 'b',
			model: { id: '@cf/test/model' },
		})
		expect(definition.persona).toEqual({ style: 'orb', mascot: 'auto', color: 'auto' })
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
		expect(PERSONA_MASCOTS).toContain(auto)
		expect(resolvePersona({ agentId: 'agent-1' }).mascot).toBe(auto)
		expect(
			resolvePersona({ choice: { mascot: 'owl', color: 'auto' }, agentId: 'agent-1' }).mascot,
		).toBe('owl')
	})

	it('keeps a chosen colour', () => {
		expect(resolvePersona({ choice: { color: 'rose' }, agentId: 'agent-1' }).color).toBe('rose')
	})
})
