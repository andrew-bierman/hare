'use client'

import { BookIcon, ChevronDownIcon } from 'lucide-react'
import { type ComponentProps, memo } from 'react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { cn } from '@/lib/utils'

/** Extracts a concise display hostname from an HTTP(S) source URL, or null if invalid. */
export function sourceHostname(href: string | undefined): string | null {
	if (!href) return null
	try {
		const parsed = new URL(href)
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
		return parsed.hostname.replace(/^www\./i, '') || null
	} catch {
		return null
	}
}

export type SourcesProps = ComponentProps<typeof Collapsible>

export const Sources = memo(function Sources({ className, ...props }: SourcesProps) {
	return <Collapsible className={cn('not-prose mb-4 text-primary text-xs', className)} {...props} />
})

export type SourcesTriggerProps = ComponentProps<typeof CollapsibleTrigger> & {
	count: number
}

export const SourcesTrigger = memo(function SourcesTrigger({
	className,
	count,
	children,
	...props
}: SourcesTriggerProps) {
	return (
		<CollapsibleTrigger className={cn('flex items-center gap-2', className)} {...props}>
			{children ?? (
				<>
					<p className="font-medium">
						Used {count} {count === 1 ? 'source' : 'sources'}
					</p>
					<ChevronDownIcon className="h-4 w-4" />
				</>
			)}
		</CollapsibleTrigger>
	)
})

export type SourcesContentProps = ComponentProps<typeof CollapsibleContent>

export const SourcesContent = memo(function SourcesContent({
	className,
	...props
}: SourcesContentProps) {
	return (
		<CollapsibleContent
			className={cn(
				'mt-3 flex w-full max-w-full flex-col gap-2',
				'data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:slide-in-from-top-2 outline-none data-[state=closed]:animate-out data-[state=open]:animate-in',
				className,
			)}
			{...props}
		/>
	)
})

export type SourceProps = ComponentProps<'a'>

export const Source = memo(function Source({ href, title, children, ...props }: SourceProps) {
	const host = sourceHostname(href)
	const showHost = host !== null && host !== title
	return (
		<a
			className="flex min-w-0 max-w-full items-start gap-2 underline-offset-4 hover:underline"
			href={href}
			rel="noreferrer"
			target="_blank"
			{...props}
		>
			{children ?? (
				<>
					<BookIcon className="mt-0.5 h-4 w-4 shrink-0" />
					<span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
						<span className="min-w-0 font-medium wrap-anywhere">{title}</span>
						{showHost && (
							<span className="min-w-0 max-w-full text-muted-foreground text-[11px] wrap-anywhere">
								{host}
							</span>
						)}
					</span>
				</>
			)}
		</a>
	)
})
