// How an agent looks: the colour of the orb that stands for it in chat and calls. Stored in the definition,
// so it is versioned, exported and shared by every client. `auto` is picked from the agent id, the same
// everywhere.

export const PERSONA_COLORS = ['graphite', 'indigo', 'teal', 'green', 'amber', 'rose'] as const

export type PersonaColor = (typeof PERSONA_COLORS)[number]

export const PERSONA_COLOR_LABELS: Record<PersonaColor, string> = {
	graphite: 'Graphite',
	indigo: 'Indigo',
	teal: 'Teal',
	green: 'Green',
	amber: 'Amber',
	rose: 'Rose',
}

/** One mid tone each, so the same value reads on light and dark backgrounds. */
export const PERSONA_COLOR_HEX: Record<PersonaColor, `#${string}`> = {
	graphite: '#8a8a99',
	indigo: '#6366f1',
	teal: '#14b8a6',
	green: '#22c55e',
	amber: '#f59e0b',
	rose: '#f43f5e',
}

export interface PersonaChoice {
	color: PersonaColor | 'auto'
}

export interface PersonaLook {
	color: PersonaColor
}

/** Graphite reads as grey on a large orb, so it is picked by hand only. Apple does the same. */
const AUTO_COLORS = PERSONA_COLORS.slice(1)

/** FNV-1a: small, stable across runtimes and easy to port to Swift. */
function hash(text: string): number {
	let value = 0x811c9dc5
	for (let i = 0; i < text.length; i += 1) {
		value = Math.imul(value ^ text.charCodeAt(i), 0x01000193)
	}
	return value >>> 0
}

/** The look actually shown: the saved colour, or with `auto` one picked from the agent id. */
export function resolvePersona({
	choice,
	agentId,
}: {
	choice?: PersonaChoice
	agentId: string
}): PersonaLook {
	return {
		color:
			!choice || choice.color === 'auto'
				? AUTO_COLORS[hash(`color:${agentId}`) % AUTO_COLORS.length]!
				: choice.color,
	}
}
