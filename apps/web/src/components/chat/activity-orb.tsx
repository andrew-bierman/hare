// What the agent is doing right now: a small thinking-orbs dot cloud (MIT) in the agent's colour. The
// persona says who; this says what. The library holds a still frame under Reduce Motion.
import type { PersonaColor, PersonaLook } from '@hare/definition'
import { useTheme } from 'next-themes'
import { ThinkingOrb } from 'thinking-orbs'
import type { PersonaState } from '@/lib/presence'

/** Deeper than the persona's tint: the library fades far dots towards the page, so thin ink vanishes. */
const INK: Record<PersonaColor, { light: string; dark: string }> = {
	graphite: { light: '#27272a', dark: '#f4f4f5' },
	indigo: { light: '#3730a3', dark: '#c7d2fe' },
	teal: { light: '#115e59', dark: '#99f6e4' },
	green: { light: '#166534', dark: '#bbf7d0' },
	amber: { light: '#92400e', dark: '#fde68a' },
	rose: { light: '#9f1239', dark: '#fecdd3' },
}

export function ActivityOrb({ look, state }: { look: PersonaLook; state: PersonaState }) {
	const theme = useTheme().resolvedTheme === 'dark' ? 'dark' : 'light'
	return (
		<ThinkingOrb
			aria-hidden="true"
			data-slot="activity-orb"
			state={state === 'tool' ? 'working' : state === 'speaking' ? 'composing' : 'solving'}
			// The library's presets are 20 and 64px: the large one, drawn at 28px with fewer, bolder dots.
			size={64}
			dots={0.5}
			dotSize={2.4}
			style={{ width: 28, height: 28 }}
			theme={theme}
			color={INK[look.color][theme]}
			className="shrink-0"
		/>
	)
}
