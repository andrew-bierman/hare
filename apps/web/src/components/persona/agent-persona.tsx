// The agent's presence: one small character whose face says what the agent is doing. Each state has its own
// face and mark, so it reads with motion turned off; motion (styles.css) only runs when the viewer allows it.
import type { PersonaColor, PersonaLook, PersonaShape, PersonaTemperament } from '@hare/definition'
import { HandIcon, MoonIcon, TriangleAlertIcon, WrenchIcon } from 'lucide-react'
import { memo, useEffect, useRef } from 'react'
import { PERSONA_STATE_LABELS, type PersonaState } from '@/lib/presence'
import { cn } from '@/lib/utils'
import { subscribeVoiceLevel } from '@/lib/voice-level'

const BODY: Record<PersonaShape, string> = {
	orb: 'M50 10a40 40 0 1 1 0 80a40 40 0 1 1 0-80Z',
	pebble: 'M52 12c27 0 40 14 40 37s-13 39-42 39S9 74 9 52s16-40 43-40Z',
	ghost:
		'M50 10c22 0 36 17 36 40v35c0 5-5 6-8 3l-6-5-9 7c-2 1-3 1-5 0l-8-7-8 7c-2 1-3 1-5 0l-9-7-6 5c-3 3-8 2-8-3V50c0-23 14-40 36-40Z',
	bot: 'M32 18h36c14 0 22 8 22 22v26c0 14-8 22-22 22H32c-14 0-22-8-22-22V40c0-14 8-22 22-22Z',
}

/** Eye width, height and corner radius. */
const EYES: Record<PersonaTemperament, { width: number; height: number; radius: number }> = {
	calm: { width: 9, height: 11, radius: 4.5 },
	cheerful: { width: 10, height: 15, radius: 5 },
	focused: { width: 12, height: 6, radius: 3 },
}

const RESTING_MOUTH: Record<PersonaTemperament, string> = {
	calm: 'M43 66q7 4 14 0',
	cheerful: 'M39 63q11 12 22 0',
	focused: 'M44 67h12',
}

function Mouth({ state, temperament }: { state: PersonaState; temperament: PersonaTemperament }) {
	if (state === 'speaking') {
		return <ellipse className="persona-mouth" cx="50" cy="67" rx="7" ry="6" />
	}
	if (state === 'approval' || state === 'listening') {
		return <circle cx="50" cy="67" r="3.5" />
	}
	const d =
		state === 'error'
			? 'M41 70q9-8 18 0'
			: state === 'thinking' || state === 'tool' || state === 'asleep'
				? 'M45 68h10'
				: RESTING_MOUTH[temperament]
	return <path className="persona-stroke" d={d} />
}

function Eyes({ state, temperament }: { state: PersonaState; temperament: PersonaTemperament }) {
	if (state === 'asleep') {
		return <path className="persona-stroke" d="M32 48q6 5 12 0M56 48q6 5 12 0" />
	}
	if (state === 'error') {
		return <path className="persona-stroke" d="m33 43 10 10m0-10L33 53m24-10 10 10m0-10L57 53" />
	}
	const { width, height, radius } = EYES[temperament]
	return (
		<g className="persona-eyes">
			{[38, 62].map((x) => (
				<g key={x} className="persona-eye">
					<rect x={x - width / 2} y={48 - height / 2} width={width} height={height} rx={radius} />
					<circle
						className="persona-glint"
						cx={x + width / 6}
						cy={48 - height / 5}
						r={height / 6}
					/>
				</g>
			))}
		</g>
	)
}

/** The mark beside the face that names the state at a glance. */
function Mark({ state }: { state: PersonaState }) {
	if (state === 'listening') {
		return (
			<path
				className="persona-waves"
				d="M5 38q-7 12 0 24M95 38q7 12 0 24M-4 30q-11 20 0 40M104 30q11 20 0 40"
			/>
		)
	}
	if (state === 'thinking') {
		return (
			<g className="persona-dots">
				<circle cx="78" cy="14" r="4" />
				<circle cx="90" cy="8" r="5" />
				<circle cx="103" cy="0" r="6" />
			</g>
		)
	}
	if (state === 'asleep') {
		return <MoonIcon className="persona-moon" x={72} y={0} width={28} height={28} />
	}
	const Icon =
		state === 'tool'
			? WrenchIcon
			: state === 'approval'
				? HandIcon
				: state === 'error'
					? TriangleAlertIcon
					: null
	if (!Icon) return null
	return (
		<g className="persona-badge">
			<circle cx="80" cy="79" r="20" />
			<Icon x={68} y={67} width={24} height={24} strokeWidth={2.4} />
		</g>
	)
}

export const AgentPersona = memo(function AgentPersona({
	look,
	state = 'idle',
	live = false,
	label,
	className,
}: {
	look: PersonaLook
	state?: PersonaState
	/** Follow the microphone level while listening; for the call stage. */
	live?: boolean
	/** Names the persona for screen readers; decorative when left out. */
	label?: string
	className?: string
}) {
	const ref = useRef<HTMLSpanElement>(null)
	useEffect(() => {
		if (!live) return
		return subscribeVoiceLevel((level) => {
			ref.current?.style.setProperty('--persona-level', Math.min(1, level * 6).toFixed(2))
		})
	}, [live])
	return (
		<span
			ref={ref}
			data-slot="persona"
			data-state={state}
			data-shape={look.shape}
			data-color={look.color satisfies PersonaColor}
			data-temperament={look.temperament}
			role={label ? 'img' : undefined}
			aria-label={label ? `${label}: ${PERSONA_STATE_LABELS[state]}` : undefined}
			aria-hidden={label ? undefined : true}
			className={cn('persona inline-block size-10 shrink-0 select-none', className)}
		>
			<svg viewBox="0 0 100 100" className="size-full overflow-visible" aria-hidden="true">
				<g className="persona-figure">
					{look.shape === 'bot' && <path className="persona-antenna" d="M50 19V6m0 0h.01" />}
					<path className="persona-body" d={BODY[look.shape]} />
					<ellipse className="persona-sheen" cx="36" cy="29" rx="13" ry="7" />
					<g className="persona-face">
						{state !== 'error' && <path className="persona-cheeks" d="M23 61h7M70 61h7" />}
						<Eyes state={state} temperament={look.temperament} />
						<Mouth state={state} temperament={look.temperament} />
					</g>
				</g>
				<Mark state={state} />
			</svg>
		</span>
	)
})
