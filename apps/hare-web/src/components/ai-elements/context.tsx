'use client'

import { formatMicroUsd } from '@hare/kit/browser'
import type { LanguageModelUsage } from 'ai'
import { type ComponentProps, createContext, useContext } from 'react'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

const PERCENT_MAX = 100
const ICON_RADIUS = 10
const ICON_VIEWBOX = 24
const ICON_CENTER = 12
const ICON_STROKE_WIDTH = 2

type ContextSchema = {
	usedTokens: number
	maxTokens: number
	usage?: LanguageModelUsage
	modelLabel?: string
	costMicroUsd?: number
	compactAfterTokens?: number | null
}

const ContextContext = createContext<ContextSchema | null>(null)

const useContextValue = () => {
	const context = useContext(ContextContext)
	if (!context) {
		throw new Error('Context components must be used within Context')
	}
	return context
}

export type ContextProps = ComponentProps<typeof HoverCard> & ContextSchema

export const Context = ({
	usedTokens,
	maxTokens,
	usage,
	modelLabel,
	costMicroUsd,
	compactAfterTokens,
	...props
}: ContextProps) => (
	<ContextContext.Provider
		value={{ usedTokens, maxTokens, usage, modelLabel, costMicroUsd, compactAfterTokens }}
	>
		<HoverCard closeDelay={0} openDelay={0} {...props} />
	</ContextContext.Provider>
)

const ContextIcon = () => {
	const { usedTokens, maxTokens } = useContextValue()
	const circumference = 2 * Math.PI * ICON_RADIUS
	const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0
	const dashOffset = circumference * (1 - usedPercent)

	return (
		<svg
			aria-label="Model context usage"
			height="20"
			role="img"
			style={{ color: 'currentcolor' }}
			viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}
			width="20"
		>
			<circle
				cx={ICON_CENTER}
				cy={ICON_CENTER}
				fill="none"
				opacity="0.25"
				r={ICON_RADIUS}
				stroke="currentColor"
				strokeWidth={ICON_STROKE_WIDTH}
			/>
			<circle
				cx={ICON_CENTER}
				cy={ICON_CENTER}
				fill="none"
				opacity="0.7"
				r={ICON_RADIUS}
				stroke="currentColor"
				strokeDasharray={`${circumference} ${circumference}`}
				strokeDashoffset={dashOffset}
				strokeLinecap="round"
				strokeWidth={ICON_STROKE_WIDTH}
				style={{ transformOrigin: 'center', transform: 'rotate(-90deg)' }}
			/>
		</svg>
	)
}

export type ContextTriggerProps = ComponentProps<typeof Button>

export const ContextTrigger = ({ children, ...props }: ContextTriggerProps) => {
	const { usedTokens, maxTokens } = useContextValue()
	const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0
	const renderedPercent = new Intl.NumberFormat('en-US', {
		style: 'percent',
		maximumFractionDigits: 1,
	}).format(usedPercent)

	return (
		<HoverCardTrigger asChild>
			{children ?? (
				<Button size="sm" type="button" variant="ghost" {...props}>
					<span className="font-medium text-muted-foreground text-xs">{renderedPercent}</span>
					<ContextIcon />
				</Button>
			)}
		</HoverCardTrigger>
	)
}

export type ContextContentProps = ComponentProps<typeof HoverCardContent>

export const ContextContent = ({ className, ...props }: ContextContentProps) => (
	<HoverCardContent className={cn('min-w-60 divide-y overflow-hidden p-0', className)} {...props} />
)

export type ContextContentHeaderProps = ComponentProps<'div'>

export const ContextContentHeader = ({
	children,
	className,
	...props
}: ContextContentHeaderProps) => {
	const { usedTokens, maxTokens } = useContextValue()
	const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0
	const displayPct = new Intl.NumberFormat('en-US', {
		style: 'percent',
		maximumFractionDigits: 1,
	}).format(usedPercent)
	const used = new Intl.NumberFormat('en-US', { notation: 'compact' }).format(usedTokens)
	const total = new Intl.NumberFormat('en-US', { notation: 'compact' }).format(maxTokens)

	return (
		<div className={cn('w-full space-y-2 p-3', className)} {...props}>
			{children ?? (
				<>
					<div className="flex items-center justify-between gap-3 text-xs">
						<p>{displayPct}</p>
						<p className="font-mono text-muted-foreground">
							{used} / {total}
						</p>
					</div>
					<div className="space-y-2">
						<Progress className="bg-muted" value={usedPercent * PERCENT_MAX} />
					</div>
				</>
			)}
		</div>
	)
}

export type ContextContentBodyProps = ComponentProps<'div'>

export const ContextContentBody = ({ children, className, ...props }: ContextContentBodyProps) => (
	<div className={cn('w-full space-y-1.5 p-3 text-xs', className)} {...props}>
		{children}
	</div>
)

export type ContextContentFooterProps = ComponentProps<'div'>

export const ContextContentFooter = ({
	children,
	className,
	...props
}: ContextContentFooterProps) => {
	const { costMicroUsd } = useContextValue()

	return (
		<div
			className={cn(
				'flex w-full items-center justify-between gap-3 bg-secondary p-3 text-xs',
				className,
			)}
			{...props}
		>
			{children ?? (
				<>
					<span className="text-muted-foreground">Last turn cost</span>
					<span>{costMicroUsd !== undefined ? formatMicroUsd(costMicroUsd) : '—'}</span>
				</>
			)}
		</div>
	)
}

export const ContextModelInfo = ({ className, ...props }: ComponentProps<'div'>) => {
	const { modelLabel, compactAfterTokens } = useContextValue()
	if (!modelLabel && !compactAfterTokens) return null

	return (
		<div className={cn('space-y-1.5', className)} {...props}>
			{modelLabel && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-muted-foreground">Model</span>
					<span className="max-w-36 truncate font-mono">{modelLabel}</span>
				</div>
			)}
			{compactAfterTokens !== undefined && compactAfterTokens !== null && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-muted-foreground">Auto-compact</span>
					<span className="font-mono">
						{new Intl.NumberFormat('en-US', { notation: 'compact' }).format(compactAfterTokens)}
					</span>
				</div>
			)}
		</div>
	)
}
