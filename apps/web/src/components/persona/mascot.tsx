// The other avatar: a Moodbots mascot in the agent's colour and finish. It holds a still pose unless asked
// to move, and follows Reduce Motion through `still`.
import { DEFAULT_MASCOT_LOOK, PERSONA_COLOR_HEX, type PersonaLook } from '@hare/definition'
import { memo, useEffect, useRef } from 'react'
import type { PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import { type MascotOptions, type MountedMascot, mountMascot } from './mascot-engine'

// The library's own `thinking` and `blocked` replace the body; these keep it and add a badge. An idle
// agent wears its resting expression.
export const MASCOT_STATE: Record<Exclude<PersonaState, 'idle'>, string> = {
	listening: 'listening',
	thinking: 'loading',
	tool: 'working',
	speaking: 'speaking',
	approval: 'waiting',
	happy: 'done',
	error: 'alert',
	asleep: 'sleeping',
}

function mascotOptions(look: PersonaLook, state: PersonaState, still: boolean): MascotOptions {
	const { mascotColor, expression, followPointer, ...mascot } = { ...DEFAULT_MASCOT_LOOK, ...look }
	return {
		shape: look.mascot ?? 'robot',
		finish: mascot.finish,
		color: mascotColor === 'persona' ? PERSONA_COLOR_HEX[look.color] : mascotColor,
		eyeColor: mascot.eyeColor,
		mood: mascot.mood,
		depth: mascot.depth,
		state: (state === 'idle' ? expression : MASCOT_STATE[state]) as MascotOptions['state'],
		followPointer: followPointer && !still,
		still,
	}
}

const Mascot = memo(function Mascot({
	look,
	state,
	still,
	className,
}: {
	look: PersonaLook
	state: PersonaState
	still: boolean
	className?: string
}) {
	const host = useRef<HTMLSpanElement>(null)
	const mascot = useRef<MountedMascot | null>(null)
	const latest = useRef({ look, state, still })
	latest.current = { look, state, still }
	useEffect(() => {
		const { look, state, still } = latest.current
		const mounted = mountMascot(host.current!, mascotOptions(look, state, still))
		mascot.current = mounted
		return () => mounted.destroy()
	}, [])
	useEffect(() => mascot.current?.update(mascotOptions(look, state, still)), [look, state, still])
	return <span ref={host} data-slot="mascot" className={cn('block', className)} />
})

export default Mascot
