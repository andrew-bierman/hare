'use client'

import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon } from 'lucide-react'
import {
	type ComponentProps,
	createContext,
	memo,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from 'react'
import { Badge } from '@/components/ui/badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { citationHostLabel, safeCitationHref } from '@/lib/ai-elements-ux'
import { cn } from '@/lib/utils'

export type InlineCitationProps = ComponentProps<'span'>

export const InlineCitation = ({ className, ...props }: InlineCitationProps) => (
	<span className={cn('group inline items-center gap-1', className)} {...props} />
)

export type InlineCitationTextProps = ComponentProps<'span'>

export const InlineCitationText = ({ className, ...props }: InlineCitationTextProps) => (
	<span className={cn('transition-colors group-hover:bg-accent', className)} {...props} />
)

export type InlineCitationCardProps = ComponentProps<typeof HoverCard>

export const InlineCitationCard = (props: InlineCitationCardProps) => (
	<HoverCard closeDelay={0} openDelay={0} {...props} />
)

export type InlineCitationCardTriggerProps = ComponentProps<typeof Badge> & {
	sources: string[]
}

export const InlineCitationCardTrigger = memo(function InlineCitationCardTrigger({
	sources,
	className,
	...props
}: InlineCitationCardTriggerProps) {
	const firstSource = sources[0]
	const hostLabel = useMemo(() => citationHostLabel(firstSource), [firstSource])

	return (
		<HoverCardTrigger asChild>
			<Badge
				className={cn('ml-1 min-w-0 max-w-full shrink cursor-pointer rounded-full', className)}
				variant="secondary"
				title={sources[0]}
				{...props}
			>
				{firstSource ? (
					<>
						<span className="truncate">{hostLabel}</span>
						{sources.length > 1 ? ` +${sources.length - 1}` : ''}
					</>
				) : (
					'unknown'
				)}
			</Badge>
		</HoverCardTrigger>
	)
})

export type InlineCitationCardBodyProps = ComponentProps<'div'>

export const InlineCitationCardBody = ({ className, ...props }: InlineCitationCardBodyProps) => (
	<HoverCardContent className={cn('relative w-80 p-0', className)} {...props} />
)

interface CarouselContextValue {
	index: number
	count: number
	setCount: (count: number) => void
	prev: () => void
	next: () => void
}

const CarouselContext = createContext<CarouselContextValue | null>(null)

export type InlineCitationCarouselProps = ComponentProps<'div'>

export const InlineCitationCarousel = ({
	className,
	children,
	...props
}: InlineCitationCarouselProps) => {
	const [index, setIndex] = useState(0)
	const [count, setCount] = useState(0)

	const prev = useCallback(() => {
		setIndex((i) => (count > 0 ? (i - 1 + count) % count : 0))
	}, [count])

	const next = useCallback(() => {
		setIndex((i) => (count > 0 ? (i + 1) % count : 0))
	}, [count])

	const contextValue = useMemo(
		() => ({ index, count, setCount, prev, next }),
		[index, count, prev, next],
	)

	return (
		<CarouselContext.Provider value={contextValue}>
			<div className={cn('w-full', className)} {...props}>
				{children}
			</div>
		</CarouselContext.Provider>
	)
}

export type InlineCitationCarouselContentProps = ComponentProps<'div'>

export const InlineCitationCarouselContent = ({
	className,
	children,
	...props
}: InlineCitationCarouselContentProps) => {
	const ctx = useContext(CarouselContext)
	const setCount = ctx?.setCount
	const items = Array.isArray(children) ? children : children ? [children] : []

	useEffect(() => {
		setCount?.(items.length)
	}, [setCount, items.length])

	const activeIndex = ctx ? Math.min(ctx.index, Math.max(0, items.length - 1)) : 0

	return (
		<div className={cn('overflow-hidden', className)} {...props}>
			{items[activeIndex] ?? null}
		</div>
	)
}

export type InlineCitationCarouselItemProps = ComponentProps<'div'>

export const InlineCitationCarouselItem = ({
	className,
	...props
}: InlineCitationCarouselItemProps) => (
	<div className={cn('w-full space-y-2 p-4 pl-8', className)} {...props} />
)

export type InlineCitationCarouselHeaderProps = ComponentProps<'div'>

export const InlineCitationCarouselHeader = memo(function InlineCitationCarouselHeader({
	className,
	...props
}: InlineCitationCarouselHeaderProps) {
	return (
		<div
			className={cn(
				'flex items-center justify-between gap-2 rounded-t-md bg-secondary p-2',
				className,
			)}
			{...props}
		/>
	)
})

export type InlineCitationCarouselIndexProps = ComponentProps<'div'>

export const InlineCitationCarouselIndex = memo(function InlineCitationCarouselIndex({
	children,
	className,
	...props
}: InlineCitationCarouselIndexProps) {
	const ctx = useContext(CarouselContext)
	const current = ctx ? ctx.index + 1 : 1
	const count = ctx?.count ?? 1

	return (
		<div
			className={cn(
				'flex flex-1 items-center justify-end px-3 py-1 text-muted-foreground text-xs tabular-nums',
				className,
			)}
			{...props}
		>
			{children ?? `${current}/${count}`}
		</div>
	)
})

export type InlineCitationCarouselPrevProps = ComponentProps<'button'>

export const InlineCitationCarouselPrev = memo(function InlineCitationCarouselPrev({
	className,
	...props
}: InlineCitationCarouselPrevProps) {
	const ctx = useContext(CarouselContext)

	return (
		<button
			aria-label="Previous"
			className={cn('shrink-0', className)}
			onClick={() => ctx?.prev()}
			type="button"
			{...props}
		>
			<ArrowLeftIcon className="size-4 text-muted-foreground" />
		</button>
	)
})

export type InlineCitationCarouselNextProps = ComponentProps<'button'>

export const InlineCitationCarouselNext = memo(function InlineCitationCarouselNext({
	className,
	...props
}: InlineCitationCarouselNextProps) {
	const ctx = useContext(CarouselContext)

	return (
		<button
			aria-label="Next"
			className={cn('shrink-0', className)}
			onClick={() => ctx?.next()}
			type="button"
			{...props}
		>
			<ArrowRightIcon className="size-4 text-muted-foreground" />
		</button>
	)
})

export type InlineCitationSourceProps = ComponentProps<'div'> & {
	title?: string
	url?: string
	description?: string
}

export const InlineCitationSource = memo(function InlineCitationSource({
	title,
	url,
	description,
	className,
	children,
	...props
}: InlineCitationSourceProps) {
	const safeHref = useMemo(() => safeCitationHref(url), [url])

	return (
		<div className={cn('space-y-1', className)} {...props}>
			{title && <h4 className="truncate font-medium text-sm leading-tight">{title}</h4>}
			{safeHref ? (
				<a
					className="inline-flex max-w-full items-center gap-1 text-muted-foreground text-xs underline-offset-2 hover:underline"
					href={safeHref}
					rel="noopener noreferrer"
					target="_blank"
				>
					<span className="truncate">{url}</span>
					<ExternalLinkIcon className="size-3 shrink-0" aria-hidden="true" />
				</a>
			) : url ? (
				<span className="block truncate text-muted-foreground text-xs">{url}</span>
			) : null}
			{description && (
				<p className="line-clamp-3 text-muted-foreground text-xs leading-relaxed">{description}</p>
			)}
			{children}
		</div>
	)
})

export type InlineCitationQuoteProps = ComponentProps<'blockquote'>

export const InlineCitationQuote = ({
	children,
	className,
	...props
}: InlineCitationQuoteProps) => (
	<blockquote
		className={cn('border-muted border-l-2 pl-3 text-muted-foreground text-xs italic', className)}
		{...props}
	>
		{children}
	</blockquote>
)
