// How an agent looks: what stands for it in chat and calls, and in which colour. Stored in the definition,
// so it is versioned, exported and shared by every client. `auto` is picked from the agent id, the same
// everywhere.

import {
	PERSONA_EXPRESSION_NAMES,
	type PERSONA_EXPRESSIONS,
	PERSONA_MASCOT_NAMES,
	type PERSONA_MASCOTS,
} from './persona-catalog'

export const PERSONA_STYLES = ['orb', 'mascot'] as const

export type PersonaStyle = (typeof PERSONA_STYLES)[number]

export const PERSONA_STYLE_LABELS: Record<PersonaStyle, string> = {
	orb: 'Orb',
	mascot: 'Mascot',
}

/** Every Moodbots shape and state, by the library's own ids. */
export { PERSONA_EXPRESSIONS, PERSONA_MASCOTS } from './persona-catalog'

export type PersonaMascot = (typeof PERSONA_MASCOTS)[number]
export type PersonaExpression = (typeof PERSONA_EXPRESSIONS)[number]
export const PERSONA_MASCOT_LABELS: Record<PersonaMascot, string> = PERSONA_MASCOT_NAMES
export const PERSONA_EXPRESSION_LABELS: Record<PersonaExpression, string> = PERSONA_EXPRESSION_NAMES

/** What `auto` picks from: the characters, so an agent is never given a fire hydrant unasked. */
export const PERSONA_AUTO_MASCOTS = [
	'robot',
	'cat',
	'fox',
	'owl',
	'ghost',
	'bunny',
	'octopus',
	'frog',
] as const satisfies readonly PersonaMascot[]

/** How a mascot's body is drawn. All but `flat` are 3D-looking, and need WebGL2. */
export const PERSONA_FINISHES = [
	'flat',
	'fluffy',
	'glass',
	'pixel',
	'clay',
	'chrome',
	'hologram',
] as const

export type PersonaFinish = (typeof PERSONA_FINISHES)[number]

export const PERSONA_FINISH_LABELS: Record<PersonaFinish, string> = {
	flat: 'Flat',
	fluffy: 'Fluffy',
	glass: 'Glass',
	pixel: 'Pixel',
	clay: 'Clay',
	chrome: 'Chrome',
	hologram: 'Holo',
}

export const PERSONA_MOODS = ['neutral', 'happy'] as const

export type PersonaMood = (typeof PERSONA_MOODS)[number]

export const PERSONA_MOOD_LABELS: Record<PersonaMood, string> = {
	neutral: 'Neutral',
	happy: 'Happy',
}

/** The swatches of Moodbots' own editor. Any other hex colour is allowed too. */
export const PERSONA_SWATCHES: Record<`#${string}`, string> = {
	'#f4f4f4': 'White',
	'#a8693f': 'Brown',
	'#f2384b': 'Red',
	'#ff6a1a': 'Orange',
	'#f8a01c': 'Amber',
	'#1fbf68': 'Green',
	'#14b3a5': 'Teal',
	'#1f7cf2': 'Blue',
	'#8b5cf6': 'Purple',
	'#ec4899': 'Pink',
	'#7a7a7a': 'Gray',
}

/** A mascot's body colour: the persona colour, the shape's own, or a hex value. */
export const PERSONA_MASCOT_COLOR_LABELS = {
	persona: 'Persona colour',
	own: 'The shape’s own',
	...PERSONA_SWATCHES,
}

export const PERSONA_EYE_COLOR_LABELS = { default: 'Near black', ...PERSONA_SWATCHES }

/** The library's natural volume, and its range. */
export const PERSONA_DEPTH = { default: 6, min: 0, max: 14 } as const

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

/** Everything about a mascot besides its shape. */
export interface MascotLook {
	finish: PersonaFinish
	/** `persona`, `own` or a hex colour. */
	mascotColor: string
	/** `default` or a hex colour. */
	eyeColor: string
	mood: PersonaMood
	depth: number
	/** What it does while the agent is ready. */
	expression: PersonaExpression
	/** Eyes follow the pointer; web only. */
	followPointer: boolean
}

export const DEFAULT_MASCOT_LOOK: MascotLook = {
	finish: 'flat',
	mascotColor: 'persona',
	eyeColor: 'default',
	mood: 'neutral',
	depth: PERSONA_DEPTH.default,
	expression: 'idle',
	followPointer: false,
}

export interface PersonaChoice extends Partial<MascotLook> {
	/** The orb when left out. */
	style?: PersonaStyle
	/** Which mascot, when the style is `mascot`. */
	mascot?: PersonaMascot | 'auto'
	color: PersonaColor | 'auto'
}

export interface PersonaLook extends Partial<MascotLook> {
	/** The orb when left out. */
	style?: PersonaStyle
	mascot?: PersonaMascot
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

/** The look actually shown: the saved style, mascot and colour, `auto` picking from the agent id. */
export function resolvePersona({
	choice,
	agentId,
}: {
	choice?: PersonaChoice
	agentId: string
}): PersonaLook {
	return {
		...DEFAULT_MASCOT_LOOK,
		...choice,
		style: choice?.style ?? 'orb',
		mascot:
			!choice?.mascot || choice.mascot === 'auto'
				? PERSONA_AUTO_MASCOTS[hash(`mascot:${agentId}`) % PERSONA_AUTO_MASCOTS.length]!
				: choice.mascot,
		color:
			!choice || choice.color === 'auto'
				? AUTO_COLORS[hash(`color:${agentId}`) % AUTO_COLORS.length]!
				: choice.color,
	}
}
