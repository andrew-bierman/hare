// What the agent is doing right now: a small thinking-orbs dot cloud (MIT) in the agent's colour. The
// persona says who; this says what. The library holds a still frame under Reduce Motion.
import { PERSONA_COLOR_HEX, type PersonaLook } from '@hare/definition'
import { ThinkingOrb } from 'thinking-orbs'
import type { PersonaState } from '@/lib/presence'

export function ActivityOrb({ look, state }: { look: PersonaLook; state: PersonaState }) {
	return (
		<ThinkingOrb
			aria-hidden="true"
			data-slot="activity-orb"
			state={state === 'tool' ? 'working' : state === 'speaking' ? 'composing' : 'solving'}
			size={20}
			color={PERSONA_COLOR_HEX[look.color]}
			className="shrink-0"
		/>
	)
}
