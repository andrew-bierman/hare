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
	calm: { width: 10.5, height: 13, radius: 5.25 },
	cheerful: { width: 11.5, height: 16, radius: 5.75 },
	focused: { width: 12.5, height: 8, radius: 4 },
}

const RESTING_MOUTH: Record<PersonaTemperament, string> = {
	calm: 'M43 66q7 4.5 14 0',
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
		state === 'happy'
			? 'M36 62q14 15 28 0'
			: state === 'error'
				? 'M40 69c3-3 6 3 10 0s7 3 10 0'
				: state === 'thinking' || state === 'tool' || state === 'asleep'
					? 'M45 68h10'
					: RESTING_MOUTH[temperament]
	return <path className="persona-stroke" d={d} />
}

function Eyes({ state, temperament }: { state: PersonaState; temperament: PersonaTemperament }) {
	if (state === 'asleep') {
		return <path className="persona-stroke" d="M32 48q6 5 12 0M56 48q6 5 12 0" />
	}
	if (state === 'happy') {
		return <path className="persona-stroke" d="M32 50q6-8 12 0M56 50q6-8 12 0" />
	}
	if (state === 'error') {
		return (
			<g className="persona-eyes">
				<path className="persona-stroke persona-brows" d="M31 41l10-4M59 37l10 4" />
				{[38, 62].map((x) => (
					<g key={x} className="persona-eye">
						<rect x={x - 4} y={46} width={8} height={8} rx={4} />
						<circle className="persona-glint" cx={x + 1.5} cy={48.5} r={1.8} />
					</g>
				))}
			</g>
		)
	}
	const { width, height, radius } = EYES[temperament]
	const glintR = Math.max(2, width / 4.2)
	const glintSmR = Math.max(1.1, width / 8.5)
	return (
		<g className="persona-eyes">
			{state === 'approval' && (
				<path className="persona-stroke persona-brows" d="M31 35q7-4 14 0M55 35q7-4 14 0" />
			)}
			{[38, 62].map((x) => (
				<g key={x} className="persona-eye">
					<rect x={x - width / 2} y={48 - height / 2} width={width} height={height} rx={radius} />
					<circle
						className="persona-glint"
						cx={x + width / 5}
						cy={48 - height / 4.5}
						r={glintR}
					/>
					<circle
						className="persona-glint persona-glint-sm"
						cx={x - width / 4.5}
						cy={48 + height / 4.5}
						r={glintSmR}
					/>
				</g>
			))}
		</g>
	)
}

/** Four-point sparkle used in the happy mark. */
function Sparkle({ cx, cy, r }: { cx: number; cy: number; r: number }) {
	return (
		<path
			d={`M${cx} ${cy - r}Q${cx} ${cy} ${cx + r} ${cy}Q${cx} ${cy} ${cx} ${cy + r}Q${cx} ${cy} ${cx - r} ${cy}Q${cx} ${cy} ${cx} ${cy - r}Z`}
		/>
	)
}

/** The mark beside the face that names the state at a glance. */
function Mark({ state }: { state: PersonaState }) {
	if (state === 'happy') {
		return (
			<g className="persona-sparkles">
				<Sparkle cx={14} cy={18} r={7} />
				<Sparkle cx={86} cy={16} r={8.5} />
				<Sparkle cx={94} cy={34} r={4.5} />
			</g>
		)
	}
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
						<path className="persona-cheeks" d="M23 61h7M70 61h7" />
						<Eyes state={state} temperament={look.temperament} />
						<Mouth state={state} temperament={look.temperament} />
					</g>
				</g>
				<Mark state={state} />
			</svg>
		</span>
	)
})
