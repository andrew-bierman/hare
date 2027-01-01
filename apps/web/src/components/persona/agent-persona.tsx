// The agent's identity in its colour: the AI Elements Persona orb, or a mascot if the agent has one. Persona
// animates idle, listening, thinking and speaking; the other states borrow one of those and add a small
// mark, so they still read apart. A plain dot of the same colour stands in while either loads, or if the
// orb cannot.
import { PERSONA_COLOR_HEX, PERSONA_COLORS, type PersonaLook } from '@hare/definition'
import {
	CheckIcon,
	HandIcon,
	type LucideIcon,
	MoonIcon,
	TriangleAlertIcon,
	WrenchIcon,
} from 'lucide-react'
import { useReducedMotion } from 'motion/react'
import { lazy, memo, Suspense, useEffect, useRef, useState } from 'react'
import type { PersonaState as OrbState } from '@/components/ai-elements/persona'
import { PERSONA_STATE_LABELS, type PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import { subscribeVoiceLevel } from '@/lib/voice-level'

// Browser only: the Rive runtime stays out of the server bundle.
const Persona = import.meta.env.SSR
	? () => null
	: lazy(async () => ({
			default: (await import('@/components/ai-elements/persona')).Persona,
		}))

// Persona's own `asleep` fades the orb away entirely, so a resting agent is a dimmed, still `idle`.
const ORB_STATE: Record<PersonaState, OrbState> = {
	idle: 'idle',
	listening: 'listening',
	thinking: 'thinking',
	tool: 'thinking',
	speaking: 'speaking',
	approval: 'listening',
	happy: 'idle',
	error: 'idle',
	asleep: 'idle',
}

const Mascot = import.meta.env.SSR ? () => null : lazy(() => import('./mascot'))

const MARKS: Partial<Record<PersonaState, LucideIcon>> = {
	tool: WrenchIcon,
	approval: HandIcon,
	happy: CheckIcon,
	error: TriangleAlertIcon,
	asleep: MoonIcon,
}

const rgb = (hex: string): [number, number, number] => [
	Number.parseInt(hex.slice(1, 3), 16),
	Number.parseInt(hex.slice(3, 5), 16),
	Number.parseInt(hex.slice(5, 7), 16),
]

// Built once, so each colour keeps one identity across renders.
const RGB = Object.fromEntries(
	PERSONA_COLORS.map((color) => [color, rgb(PERSONA_COLOR_HEX[color])]),
) as Record<PersonaLook['color'], [number, number, number]>

/** The colour alone, for swatches and places too small for the orb. */
export function PersonaDot({ look, className }: { look: PersonaLook; className?: string }) {
	const color = PERSONA_COLOR_HEX[look.color]
	return (
		<span
			aria-hidden="true"
			data-slot="persona-dot"
			className={cn('inline-block size-4 shrink-0 rounded-full', className)}
			// The highlight is opaque: a see-through white turns grey over a dark background.
			style={{
				background: `radial-gradient(circle at 35% 30%, color-mix(in srgb, white 60%, ${color}), ${color} 65%)`,
			}}
		/>
	)
}

export const AgentPersona = memo(function AgentPersona({
	look,
	state = 'idle',
	animated = false,
	live = false,
	label,
	className,
}: {
	look: PersonaLook
	state?: PersonaState
	/** Keep moving; only where the persona is large. Small ones hold a still frame. */
	animated?: boolean
	/** Follow the microphone level while listening; for the call stage. */
	live?: boolean
	/** Names the persona for screen readers; decorative when left out. */
	label?: string
	className?: string
}) {
	const ref = useRef<HTMLSpanElement>(null)
	const still = useReducedMotion() === true || !animated
	const [mounted, setMounted] = useState(false)
	const [failed, setFailed] = useState(false)
	useEffect(() => setMounted(true), [])
	useEffect(() => {
		if (!live || still) return
		return subscribeVoiceLevel((level) => {
			ref.current?.style.setProperty('scale', String(1 + Math.min(1, level * 6) * 0.14))
		})
	}, [live, still])
	// A mascot draws its own badge for trouble and for sleep.
	const ownBadge = look.style === 'mascot' && (state === 'error' || state === 'asleep')
	const Mark = ownBadge ? undefined : MARKS[state]
	const dot = <PersonaDot look={look} className="size-4/5" />
	return (
		<span
			ref={ref}
			data-slot="persona"
			data-state={state}
			data-color={look.color}
			data-style={look.style ?? 'orb'}
			role={label ? 'img' : undefined}
			aria-label={label ? `${label}: ${PERSONA_STATE_LABELS[state]}` : undefined}
			aria-hidden={label ? undefined : true}
			className={cn('relative inline-block size-10 shrink-0 select-none', className)}
		>
			<span className={cn('grid size-full place-items-center', state === 'asleep' && 'opacity-40')}>
				{mounted && look.style === 'mascot' ? (
					<Suspense fallback={dot}>
						<Mascot
							look={look}
							state={state}
							still={still}
							// Props reach outside the avatar's own box.
							className="size-4/5"
						/>
					</Suspense>
				) : mounted && !failed ? (
					<Suspense fallback={dot}>
						<Persona
							// Upstream does not repaint a mounted orb on a colour change, so remount.
							key={look.color}
							variant="obsidian"
							state={ORB_STATE[state]}
							color={RGB[look.color]}
							still={still || state === 'asleep'}
							onLoadError={() => setFailed(true)}
							className="size-full"
						/>
					</Suspense>
				) : (
					dot
				)}
			</span>
			{Mark && (
				<span
					className={cn(
						'absolute right-[4%] bottom-[4%] grid size-[38%] place-items-center rounded-full bg-background text-foreground shadow-sm ring-1 ring-border',
						state === 'error' && 'text-destructive',
					)}
				>
					<Mark className="size-3/5" />
				</span>
			)}
		</span>
	)
})
