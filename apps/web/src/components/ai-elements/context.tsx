'use client'

import { formatMicroUsd } from '@hare/kit/browser'
import type { LanguageModelUsage } from 'ai'
import { type ComponentProps, createContext, memo, useContext, useMemo } from 'react'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { Progress } from '@/components/ui/progress'
import { cn } from '@/lib/utils'

const PERCENT_MAX = 100
const ICON_RADIUS = 10
const ICON_VIEWBOX = 24
const ICON_CENTER = 12
const ICON_STROKE_WIDTH = 2
const CIRCUMFERENCE = 2 * Math.PI * ICON_RADIUS

const PERCENT_FORMATTER = new Intl.NumberFormat('en-US', {
	style: 'percent',
	maximumFractionDigits: 1,
})
const COMPACT_FORMATTER = new Intl.NumberFormat('en-US', { notation: 'compact' })

export type ContextFillTone = 'normal' | 'warning' | 'critical'

/** Classifies context utilization into normal (<75%), warning (75%–90%), or critical (>=90%). */
export function contextFillTone(usedTokens: number, maxTokens: number): ContextFillTone {
	if (maxTokens <= 0) return 'normal'
	const ratio = usedTokens / maxTokens
	if (ratio >= 0.9) return 'critical'
	if (ratio >= 0.75) return 'warning'
	return 'normal'
}

const TONE_TEXT_CLASS: Record<ContextFillTone, string> = {
	normal: 'text-foreground',
	warning: 'text-amber-700 dark:text-amber-400',
	critical: 'text-rose-700 dark:text-rose-400',
}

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
}: ContextProps) => {
	const value = useMemo<ContextSchema>(
		() => ({ usedTokens, maxTokens, usage, modelLabel, costMicroUsd, compactAfterTokens }),
		[usedTokens, maxTokens, usage, modelLabel, costMicroUsd, compactAfterTokens],
	)
	return (
		<ContextContext.Provider value={value}>
			<HoverCard closeDelay={0} openDelay={0} {...props} />
		</ContextContext.Provider>
	)
}

const ContextIcon = memo(function ContextIcon() {
	const { usedTokens, maxTokens } = useContextValue()
	const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0
	const dashOffset = CIRCUMFERENCE * (1 - usedPercent)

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
				opacity="0.85"
				r={ICON_RADIUS}
				stroke="currentColor"
				strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
				strokeDashoffset={dashOffset}
				strokeLinecap="round"
				strokeWidth={ICON_STROKE_WIDTH}
				style={{ transformOrigin: 'center', transform: 'rotate(-90deg)' }}
			/>
		</svg>
	)
})

export type ContextTriggerProps = ComponentProps<typeof Button>

export const ContextTrigger = memo(function ContextTrigger({
	children,
	className,
	...props
}: ContextTriggerProps) {
	const { usedTokens, maxTokens } = useContextValue()
	const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0
	const renderedPercent = PERCENT_FORMATTER.format(usedPercent)
	const tone = contextFillTone(usedTokens, maxTokens)

	return (
		<HoverCardTrigger asChild>
			{children ?? (
				<Button
					size="sm"
					type="button"
					variant="ghost"
					data-context-tone={tone}
					className={cn(TONE_TEXT_CLASS[tone], className)}
					{...props}
				>
					<span className="font-medium text-xs tabular-nums">{renderedPercent}</span>
					<ContextIcon />
				</Button>
			)}
		</HoverCardTrigger>
	)
})

export type ContextContentProps = ComponentProps<typeof HoverCardContent>

export const ContextContent = memo(function ContextContent({
	className,
	...props
}: ContextContentProps) {
	return (
		<HoverCardContent
			className={cn('min-w-60 divide-y overflow-hidden p-0', className)}
			{...props}
		/>
	)
})

export type ContextContentHeaderProps = ComponentProps<'div'>

export const ContextContentHeader = memo(function ContextContentHeader({
	children,
	className,
	...props
}: ContextContentHeaderProps) {
	const { usedTokens, maxTokens, compactAfterTokens } = useContextValue()
	const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0
	const displayPct = PERCENT_FORMATTER.format(usedPercent)
	const used = COMPACT_FORMATTER.format(usedTokens)
	const total = COMPACT_FORMATTER.format(maxTokens)
	const remaining = Math.max(0, maxTokens - usedTokens)
	const tone = contextFillTone(usedTokens, maxTokens)
	const compactHeadroom =
		compactAfterTokens !== undefined && compactAfterTokens !== null && compactAfterTokens > 0
			? compactAfterTokens - usedTokens
			: null

	return (
		<div className={cn('w-full space-y-2 p-3', className)} data-context-tone={tone} {...props}>
			{children ?? (
				<>
					<div className="flex items-center justify-between gap-3 text-xs">
						<p className={cn('font-medium tabular-nums', TONE_TEXT_CLASS[tone])}>{displayPct}</p>
						<p className="font-mono text-muted-foreground tabular-nums">
							{used} / {total}
						</p>
					</div>
					<div className="space-y-1.5">
						<Progress className="bg-muted" value={usedPercent * PERCENT_MAX} />
						<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
							<span>{COMPACT_FORMATTER.format(remaining)} left</span>
							{compactHeadroom !== null && (
								<span>
									{compactHeadroom > 0
										? `Compacts in ${COMPACT_FORMATTER.format(compactHeadroom)}`
										: 'Compaction ready'}
								</span>
							)}
						</div>
					</div>
				</>
			)}
		</div>
	)
})

export type ContextContentBodyProps = ComponentProps<'div'>

export const ContextContentBody = memo(function ContextContentBody({
	children,
	className,
	...props
}: ContextContentBodyProps) {
	return (
		<div className={cn('w-full space-y-1.5 p-3 text-xs', className)} {...props}>
			{children}
		</div>
	)
})

export type ContextContentFooterProps = ComponentProps<'div'>

export const ContextContentFooter = memo(function ContextContentFooter({
	children,
	className,
	...props
}: ContextContentFooterProps) {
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
					<span className="tabular-nums">
						{costMicroUsd !== undefined ? formatMicroUsd(costMicroUsd) : '—'}
					</span>
				</>
			)}
		</div>
	)
})

export const ContextModelInfo = memo(function ContextModelInfo({
	className,
	...props
}: ComponentProps<'div'>) {
	const { modelLabel, compactAfterTokens, usage } = useContextValue()
	const cacheReadTokens = usage?.inputTokenDetails.cacheReadTokens
	const reasoningTokens = usage?.outputTokenDetails.reasoningTokens
	const hasUsageDetails =
		usage !== undefined &&
		(usage.inputTokens !== undefined ||
			usage.outputTokens !== undefined ||
			(cacheReadTokens ?? 0) > 0 ||
			(reasoningTokens ?? 0) > 0)
	if (!modelLabel && !compactAfterTokens && !hasUsageDetails) return null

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
					<span className="font-mono tabular-nums">
						{COMPACT_FORMATTER.format(compactAfterTokens)}
					</span>
				</div>
			)}
			{usage?.inputTokens !== undefined && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-muted-foreground">Last input</span>
					<span className="font-mono tabular-nums">
						{COMPACT_FORMATTER.format(usage.inputTokens)}
					</span>
				</div>
			)}
			{usage?.outputTokens !== undefined && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-muted-foreground">Last output</span>
					<span className="font-mono tabular-nums">
						{COMPACT_FORMATTER.format(usage.outputTokens)}
					</span>
				</div>
			)}
			{cacheReadTokens !== undefined && cacheReadTokens > 0 && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-muted-foreground">Cached input</span>
					<span className="font-mono text-emerald-700 tabular-nums dark:text-emerald-400">
						{COMPACT_FORMATTER.format(cacheReadTokens)}
					</span>
				</div>
			)}
			{reasoningTokens !== undefined && reasoningTokens > 0 && (
				<div className="flex items-center justify-between gap-3">
					<span className="text-muted-foreground">Reasoning</span>
					<span className="font-mono tabular-nums">
						{COMPACT_FORMATTER.format(reasoningTokens)}
					</span>
				</div>
			)}
		</div>
	)
})
