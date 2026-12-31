'use client'

import { ArrowLeftIcon, ArrowRightIcon } from 'lucide-react'
import {
	type ComponentProps,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useState,
} from 'react'
import { Badge } from '@/components/ui/badge'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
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

export const InlineCitationCardTrigger = ({
	sources,
	className,
	...props
}: InlineCitationCardTriggerProps) => {
	let hostLabel = 'unknown'
	if (sources[0]) {
		try {
			hostLabel = new URL(sources[0]).hostname.replace(/^www\./, '')
		} catch {
			hostLabel = sources[0]
		}
	}

	return (
		<HoverCardTrigger asChild>
			<Badge
				className={cn(
					'ml-1 min-w-0 max-w-[calc(100%-0.25rem)] shrink cursor-pointer rounded-full',
					className,
				)}
				variant="secondary"
				title={sources[0]}
				{...props}
			>
				{sources[0] ? (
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
}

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

	return (
		<CarouselContext.Provider value={{ index, count, setCount, prev, next }}>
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
	const items = Array.isArray(children) ? children : children ? [children] : []

	useEffect(() => {
		ctx?.setCount(items.length)
	}, [ctx, items.length])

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

export const InlineCitationCarouselHeader = ({
	className,
	...props
}: InlineCitationCarouselHeaderProps) => (
	<div
		className={cn(
			'flex items-center justify-between gap-2 rounded-t-md bg-secondary p-2',
			className,
		)}
		{...props}
	/>
)

export type InlineCitationCarouselIndexProps = ComponentProps<'div'>

export const InlineCitationCarouselIndex = ({
	children,
	className,
	...props
}: InlineCitationCarouselIndexProps) => {
	const ctx = useContext(CarouselContext)
	const current = ctx ? ctx.index + 1 : 1
	const count = ctx?.count ?? 1

	return (
		<div
			className={cn(
				'flex flex-1 items-center justify-end px-3 py-1 text-muted-foreground text-xs',
				className,
			)}
			{...props}
		>
			{children ?? `${current}/${count}`}
		</div>
	)
}

export type InlineCitationCarouselPrevProps = ComponentProps<'button'>

export const InlineCitationCarouselPrev = ({
	className,
	...props
}: InlineCitationCarouselPrevProps) => {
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
}

export type InlineCitationCarouselNextProps = ComponentProps<'button'>

export const InlineCitationCarouselNext = ({
	className,
	...props
}: InlineCitationCarouselNextProps) => {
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
}

export type InlineCitationSourceProps = ComponentProps<'div'> & {
	title?: string
	url?: string
	description?: string
}

export const InlineCitationSource = ({
	title,
	url,
	description,
	className,
	children,
	...props
}: InlineCitationSourceProps) => (
	<div className={cn('space-y-1', className)} {...props}>
		{title && (
			<h4 className="truncate font-medium text-sm leading-tight" title={title}>
				{title}
			</h4>
		)}
		{url && (
			<a
				className="block truncate text-muted-foreground text-xs underline-offset-2 hover:underline"
				href={url}
				rel="noreferrer"
				target="_blank"
				title={url}
			>
				{url}
			</a>
		)}
		{description && (
			<p className="line-clamp-3 text-muted-foreground text-xs leading-relaxed" title={description}>
				{description}
			</p>
		)}
		{children}
	</div>
)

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
