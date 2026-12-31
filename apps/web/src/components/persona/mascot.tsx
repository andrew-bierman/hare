// The other avatar: a Moodbots mascot in the agent's colour. The engine is drawn flat, holds a still pose
// unless asked to move, and follows Reduce Motion through `still`.
import { PERSONA_COLOR_HEX, type PersonaLook, type PersonaMascot } from '@hare/definition'
import { memo, useEffect, useRef } from 'react'
import type { PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import {
	type AvatarState,
	avatars,
	type MountedAvatar,
	mountAvatar,
} from '@/vendor/moodbots/moodbots'

export const MASCOT_STATE: Record<PersonaState, AvatarState> = {
	idle: 'idle',
	listening: 'listening',
	// The library's own `thinking` and `blocked` replace the body; these keep it and add a badge.
	thinking: 'loading',
	tool: 'working',
	speaking: 'speaking',
	approval: 'waiting',
	happy: 'done',
	error: 'alert',
	asleep: 'sleeping',
}

const Mascot = memo(function Mascot({
	mascot,
	color,
	state,
	still,
	className,
}: {
	mascot: PersonaMascot
	color: PersonaLook['color']
	state: PersonaState
	still: boolean
	className?: string
}) {
	const host = useRef<HTMLSpanElement>(null)
	const avatar = useRef<MountedAvatar | null>(null)
	const options = {
		definition: avatars[mascot],
		color: PERSONA_COLOR_HEX[color],
		state: MASCOT_STATE[state],
		still,
		// `still` already answers Reduce Motion, the same way the orb does.
		reducedMotion: false,
		// The wrapper names the persona.
		label: '',
	}
	const latest = useRef(options)
	latest.current = options
	useEffect(() => {
		const mounted = mountAvatar(host.current!, latest.current)
		avatar.current = mounted
		return () => mounted.destroy()
	}, [])
	useEffect(() => avatar.current?.update(latest.current), [mascot, color, state, still])
	return <span ref={host} data-slot="mascot" className={cn('block', className)} />
})

export default Mascot
