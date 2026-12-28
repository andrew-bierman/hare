'use client'

import { motion, useReducedMotion } from 'motion/react'
import { type ComponentProps, memo, useId } from 'react'
import { cn } from '@/lib/utils'

export type PersonaState = 'idle' | 'listening' | 'thinking' | 'speaking' | 'asleep'

export type PersonaVariant = 'obsidian' | 'mana' | 'opal' | 'halo' | 'glint' | 'command'

export type PersonaProps = Omit<ComponentProps<'div'>, 'children'> & {
	state?: PersonaState
	variant?: PersonaVariant
}

interface VariantPalette {
	coreFrom: string
	coreVia: string
	coreTo: string
	ring: string
	glow: string
}

const VARIANT_PALETTES: Record<PersonaVariant, VariantPalette> = {
	obsidian: {
		coreFrom: '#e2e8f0',
		coreVia: '#64748b',
		coreTo: '#0f172a',
		ring: '#94a3b8',
		glow: 'rgba(148, 163, 184, 0.35)',
	},
	mana: {
		coreFrom: '#c4b5fd',
		coreVia: '#6366f1',
		coreTo: '#1e1b4b',
		ring: '#818cf8',
		glow: 'rgba(99, 102, 241, 0.42)',
	},
	opal: {
		coreFrom: '#fbcfe8',
		coreVia: '#5eead4',
		coreTo: '#134e4a',
		ring: '#67e8f9',
		glow: 'rgba(94, 234, 212, 0.38)',
	},
	halo: {
		coreFrom: '#fef08a',
		coreVia: '#f59e0b',
		coreTo: '#451a03',
		ring: '#fbbf24',
		glow: 'rgba(245, 158, 11, 0.4)',
	},
	glint: {
		coreFrom: '#a7f3d0',
		coreVia: '#10b981',
		coreTo: '#064e3b',
		ring: '#34d399',
		glow: 'rgba(16, 185, 129, 0.4)',
	},
	command: {
		coreFrom: '#93c5fd',
		coreVia: '#2563eb',
		coreTo: '#0f172a',
		ring: '#60a5fa',
		glow: 'rgba(59, 130, 246, 0.4)',
	},
}

const STATE_LABELS: Record<PersonaState, string> = {
	idle: 'Idle',
	listening: 'Listening',
	thinking: 'Thinking',
	speaking: 'Speaking',
	asleep: 'Asleep',
}

const PersonaComponent = ({
	state = 'idle',
	variant = 'obsidian',
	className,
	'aria-label': ariaLabel,
	...props
}: PersonaProps) => {
	const shouldReduceMotion = useReducedMotion()
	const gradientId = useId()
	const palette = VARIANT_PALETTES[variant]
	const isAsleep = state === 'asleep'
	const animateMotion = !shouldReduceMotion && !isAsleep

	const coreAnimate = (() => {
		if (!animateMotion) {
			return { scale: isAsleep ? 0.88 : 1, opacity: isAsleep ? 0.5 : 1 }
		}
		switch (state) {
			case 'idle':
				return { scale: [1, 1.04, 1], opacity: 1 }
			case 'listening':
				return { scale: [1, 1.08, 0.98, 1], opacity: 1 }
			case 'thinking':
				return { scale: [0.96, 1.05, 0.96], opacity: 1 }
			case 'speaking':
				return { scale: [1, 1.15, 0.95, 1.12, 1], opacity: 1 }
		}
	})()

	const coreTransition = (() => {
		if (!animateMotion) return { duration: 0.2 }
		switch (state) {
			case 'idle':
				return { duration: 3.6, ease: 'easeInOut' as const, repeat: Number.POSITIVE_INFINITY }
			case 'listening':
				return { duration: 1.8, ease: 'easeInOut' as const, repeat: Number.POSITIVE_INFINITY }
			case 'thinking':
				return { duration: 1.4, ease: 'easeInOut' as const, repeat: Number.POSITIVE_INFINITY }
			case 'speaking':
				return { duration: 0.95, ease: 'easeInOut' as const, repeat: Number.POSITIVE_INFINITY }
		}
	})()

	return (
		<div
			data-slot="persona"
			data-state={state}
			data-variant={variant}
			role={ariaLabel ? 'img' : undefined}
			aria-label={ariaLabel}
			aria-hidden={ariaLabel ? undefined : true}
			title={ariaLabel ?? STATE_LABELS[state]}
			className={cn(
				'relative inline-flex size-10 shrink-0 items-center justify-center select-none',
				className,
			)}
			{...props}
		>
			<svg viewBox="0 0 64 64" className="size-full overflow-visible" aria-hidden="true">
				<defs>
					<radialGradient id={gradientId} cx="35%" cy="32%" r="68%">
						<stop offset="0%" stopColor={palette.coreFrom} />
						<stop offset="52%" stopColor={palette.coreVia} />
						<stop offset="100%" stopColor={palette.coreTo} />
					</radialGradient>
				</defs>

				{/* Outer state ring: ripples when listening, pulses when speaking */}
				{animateMotion && (state === 'listening' || state === 'speaking') && (
					<motion.circle
						cx="32"
						cy="32"
						r="22"
						fill="none"
						stroke={palette.ring}
						strokeWidth={state === 'speaking' ? 2 : 1.5}
						initial={{ scale: 0.95, opacity: 0.65 }}
						animate={{
							scale: state === 'speaking' ? [0.98, 1.32] : [0.95, 1.28],
							opacity: [0.65, 0],
						}}
						transition={{
							duration: state === 'speaking' ? 1.0 : 1.6,
							ease: 'easeOut',
							repeat: Number.POSITIVE_INFINITY,
						}}
						style={{ transformOrigin: '32px 32px' }}
					/>
				)}

				{/* Orbital arc: churns while thinking */}
				{animateMotion && state === 'thinking' && (
					<motion.circle
						cx="32"
						cy="32"
						r="25"
						fill="none"
						stroke={palette.ring}
						strokeWidth="2"
						strokeLinecap="round"
						strokeDasharray="34 124"
						animate={{ rotate: 360 }}
						transition={{
							duration: 1.4,
							ease: 'linear',
							repeat: Number.POSITIVE_INFINITY,
						}}
						style={{ transformOrigin: '32px 32px' }}
					/>
				)}

				{/* Ambient halo */}
				<circle cx="32" cy="32" r="24" fill={palette.glow} opacity={isAsleep ? 0.15 : 0.45} />

				{/* Core orb */}
				<motion.g
					animate={coreAnimate}
					transition={coreTransition}
					style={{ transformOrigin: '32px 32px' }}
				>
					<circle cx="32" cy="32" r="19" fill={`url(#${gradientId})`} />
					<circle
						cx="32"
						cy="32"
						r="18.5"
						fill="none"
						stroke={palette.ring}
						strokeOpacity={isAsleep ? 0.25 : 0.55}
						strokeWidth="1"
					/>
				</motion.g>
			</svg>
		</div>
	)
}

export const Persona = memo(PersonaComponent)
