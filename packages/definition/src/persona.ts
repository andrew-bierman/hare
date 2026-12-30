// How an agent looks: the character that stands for it in chat and calls. Stored in the definition, so it is
// versioned, exported and shared by every client. `auto` is picked from the agent id, the same everywhere.

export const PERSONA_SHAPES = ['orb', 'pebble', 'ghost', 'bot'] as const
export const PERSONA_COLORS = ['graphite', 'indigo', 'teal', 'green', 'amber', 'rose'] as const
export const PERSONA_TEMPERAMENTS = ['calm', 'cheerful', 'focused'] as const

export type PersonaShape = (typeof PERSONA_SHAPES)[number]
export type PersonaColor = (typeof PERSONA_COLORS)[number]
export type PersonaTemperament = (typeof PERSONA_TEMPERAMENTS)[number]

export const PERSONA_SHAPE_LABELS: Record<PersonaShape, string> = {
	orb: 'Orb',
	pebble: 'Pebble',
	ghost: 'Ghost',
	bot: 'Bot',
}

export const PERSONA_COLOR_LABELS: Record<PersonaColor, string> = {
	graphite: 'Graphite',
	indigo: 'Indigo',
	teal: 'Teal',
	green: 'Green',
	amber: 'Amber',
	rose: 'Rose',
}

export const PERSONA_TEMPERAMENT_LABELS: Record<PersonaTemperament, string> = {
	calm: 'Calm: round eyes, slow movement',
	cheerful: 'Cheerful: wide eyes, a bit of bounce',
	focused: 'Focused: narrow eyes, very still',
}

export interface PersonaChoice {
	shape: PersonaShape | 'auto'
	color: PersonaColor | 'auto'
	temperament: PersonaTemperament | 'auto'
}

export interface PersonaLook {
	shape: PersonaShape
	color: PersonaColor
	temperament: PersonaTemperament
}

/** FNV-1a: small, stable across runtimes and easy to port to Swift. */
function hash(text: string): number {
	let value = 0x811c9dc5
	for (let i = 0; i < text.length; i += 1) {
		value = Math.imul(value ^ text.charCodeAt(i), 0x01000193)
	}
	return value >>> 0
}

/** The look actually shown: the saved choice, with each `auto` picked from the agent id. */
export function resolvePersona({
	choice,
	agentId,
}: {
	choice?: PersonaChoice
	agentId: string
}): PersonaLook {
	const pick = <T>(options: readonly T[], salt: string): T =>
		options[hash(`${salt}:${agentId}`) % options.length]
	return {
		shape: !choice || choice.shape === 'auto' ? pick(PERSONA_SHAPES, 'shape') : choice.shape,
		color: !choice || choice.color === 'auto' ? pick(PERSONA_COLORS, 'color') : choice.color,
		temperament:
			!choice || choice.temperament === 'auto'
				? pick(PERSONA_TEMPERAMENTS, 'temperament')
				: choice.temperament,
	}
}
