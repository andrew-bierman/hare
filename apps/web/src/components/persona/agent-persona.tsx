// The agent's identity: the AI Elements Persona orb in the agent's colour. Persona animates idle,
// listening, thinking and speaking; the other states borrow one of those and add a small mark, so they
// still read apart. A plain dot of the same colour stands in while the orb loads or if it cannot.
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

// The file's `color` property is bound, but the renderer shows no change (as on Apple), so tint the
// rendered orb with a per-channel multiply matrix instead: each channel scaled by the tint, alpha kept.
const TINT_FILTER_ID = (color: PersonaLook['color']) => `persona-tint-${color}`
const tintMatrix = (color: PersonaLook['color']) => {
	const [r, g, b] = RGB[color].map((v) => (v / 255).toFixed(4)).join(' ')
	return `${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0`
}

/** The colour alone, for swatches and places too small for the orb. */
export function PersonaDot({ look, className }: { look: PersonaLook; className?: string }) {
	const color = PERSONA_COLOR_HEX[look.color]
	return (
		<span
			aria-hidden="true"
			data-slot="persona-dot"
			className={cn('inline-block size-4 shrink-0 rounded-full', className)}
			style={{ background: `radial-gradient(circle at 35% 30%, #fff9, ${color} 65%)` }}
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
	const Mark = MARKS[state]
	const dot = <PersonaDot look={look} className="size-4/5" />
	return (
		<span
			ref={ref}
			data-slot="persona"
			data-state={state}
			data-color={look.color}
			role={label ? 'img' : undefined}
			aria-label={label ? `${label}: ${PERSONA_STATE_LABELS[state]}` : undefined}
			aria-hidden={label ? undefined : true}
			className={cn('relative inline-block size-10 shrink-0 select-none', className)}
		>
			<span className={cn('grid size-full place-items-center', state === 'asleep' && 'opacity-40')}>
				{mounted && !failed ? (
					<Suspense fallback={dot}>
						<Persona
							// Upstream does not repaint a mounted orb on a colour change, so remount.
							key={look.color}
							variant="obsidian"
							state={ORB_STATE[state]}
							color={RGB[look.color]}
							style={{ filter: `url(#${TINT_FILTER_ID(look.color)})` }}
							still={still || state === 'asleep'}
							onLoadError={() => setFailed(true)}
							className="size-full"
						/>
					</Suspense>
				) : (
					dot
				)}
			</span>
			{/* The tint filter the orb above references; one per colour, shared by every orb. */}
			<svg aria-hidden="true" className="absolute size-0" focusable="false">
				<defs>
					<filter id={TINT_FILTER_ID(look.color)} colorInterpolationFilters="sRGB">
						<feColorMatrix type="matrix" values={tintMatrix(look.color)} />
					</filter>
				</defs>
			</svg>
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
