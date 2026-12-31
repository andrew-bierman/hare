'use client'

import type { FileUIPart, SourceDocumentUIPart } from 'ai'
import {
	FileTextIcon,
	GlobeIcon,
	ImageIcon,
	Music2Icon,
	PaperclipIcon,
	VideoIcon,
	XIcon,
} from 'lucide-react'
import {
	type ComponentProps,
	createContext,
	type HTMLAttributes,
	type ReactNode,
	useCallback,
	useContext,
	useMemo,
} from 'react'
import { Button } from '@/components/ui/button'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { cn } from '@/lib/utils'

export type AttachmentData = (FileUIPart & { id: string }) | (SourceDocumentUIPart & { id: string })

export type AttachmentMediaCategory =
	'image' | 'video' | 'audio' | 'document' | 'source' | 'unknown'

export type AttachmentVariant = 'grid' | 'inline' | 'list'

export const getMediaCategory = (data: AttachmentData): AttachmentMediaCategory => {
	if (data.type === 'source-document') {
		return 'source'
	}
	const mediaType = data.mediaType ?? ''
	if (mediaType.startsWith('image/')) return 'image'
	if (mediaType.startsWith('video/')) return 'video'
	if (mediaType.startsWith('audio/')) return 'audio'
	if (
		mediaType.startsWith('text/') ||
		mediaType.includes('pdf') ||
		mediaType.includes('document')
	) {
		return 'document'
	}
	return 'unknown'
}

export const getAttachmentLabel = (data: AttachmentData): string => {
	if (data.type === 'source-document') {
		return data.title || data.filename || 'Source'
	}
	if (data.filename) {
		return data.filename
	}
	const category = getMediaCategory(data)
	return category === 'unknown'
		? 'Attachment'
		: category.charAt(0).toUpperCase() + category.slice(1)
}

interface AttachmentsContextValue {
	variant: AttachmentVariant
}

const AttachmentsContext = createContext<AttachmentsContextValue | null>(null)

export const useAttachmentsContext = () =>
	useContext(AttachmentsContext) ?? { variant: 'grid' as AttachmentVariant }

interface AttachmentContextValue {
	data: AttachmentData
	mediaCategory: AttachmentMediaCategory
	onRemove?: () => void
	variant: AttachmentVariant
}

const AttachmentContext = createContext<AttachmentContextValue | null>(null)

export const useAttachmentContext = () => {
	const ctx = useContext(AttachmentContext)
	if (!ctx) {
		throw new Error('Attachment components must be used within <Attachment>')
	}
	return ctx
}

export type AttachmentsProps = HTMLAttributes<HTMLDivElement> & {
	variant?: AttachmentVariant
}

export const Attachments = ({
	variant = 'grid',
	className,
	children,
	...props
}: AttachmentsProps) => {
	const value = useMemo(() => ({ variant }), [variant])
	return (
		<AttachmentsContext.Provider value={value}>
			<div
				className={cn(
					'flex items-start',
					variant === 'list' ? 'flex-col gap-2' : 'flex-wrap gap-2',
					variant === 'grid' && 'ml-auto w-fit',
					className,
				)}
				{...props}
			>
				{children}
			</div>
		</AttachmentsContext.Provider>
	)
}

export type AttachmentProps = HTMLAttributes<HTMLDivElement> & {
	data: AttachmentData
	onRemove?: () => void
}

export const Attachment = ({ data, onRemove, className, children, ...props }: AttachmentProps) => {
	const { variant } = useAttachmentsContext()
	const mediaCategory = getMediaCategory(data)
	const value = useMemo(
		() => ({ data, mediaCategory, onRemove, variant }),
		[data, mediaCategory, onRemove, variant],
	)

	return (
		<AttachmentContext.Provider value={value}>
			<div
				className={cn(
					'group relative flex items-center gap-2 rounded-lg border bg-background text-sm transition-colors',
					variant === 'grid' && 'size-24 flex-col justify-center overflow-hidden p-0',
					variant === 'inline' && 'h-8 px-2.5 py-1',
					variant === 'list' && 'w-full px-3 py-2',
					className,
				)}
				{...props}
			>
				{children}
			</div>
		</AttachmentContext.Provider>
	)
}

export type AttachmentPreviewProps = HTMLAttributes<HTMLDivElement> & {
	fallbackIcon?: ReactNode
}

export const AttachmentPreview = ({
	fallbackIcon,
	className,
	...props
}: AttachmentPreviewProps) => {
	const { data, mediaCategory, variant } = useAttachmentContext()

	const icon = useMemo(() => {
		if (fallbackIcon) return fallbackIcon
		switch (mediaCategory) {
			case 'image':
				return <ImageIcon className="size-4 text-muted-foreground" />
			case 'video':
				return <VideoIcon className="size-4 text-muted-foreground" />
			case 'audio':
				return <Music2Icon className="size-4 text-muted-foreground" />
			case 'source':
				return <GlobeIcon className="size-4 text-muted-foreground" />
			case 'document':
				return <FileTextIcon className="size-4 text-muted-foreground" />
			default:
				return <PaperclipIcon className="size-4 text-muted-foreground" />
		}
	}, [fallbackIcon, mediaCategory])

	if (mediaCategory === 'image' && data.type === 'file' && data.url) {
		return (
			<div
				className={cn(
					'flex shrink-0 items-center justify-center overflow-hidden rounded bg-muted',
					variant === 'grid' ? 'size-full' : 'size-5',
					className,
				)}
				{...props}
			>
				<img alt={getAttachmentLabel(data)} className="size-full object-cover" src={data.url} />
			</div>
		)
	}

	return (
		<div
			className={cn(
				'flex shrink-0 items-center justify-center rounded bg-muted',
				variant === 'grid' ? 'size-full' : 'size-5',
				className,
			)}
			{...props}
		>
			{icon}
		</div>
	)
}

export type AttachmentInfoProps = HTMLAttributes<HTMLDivElement> & {
	showMediaType?: boolean
}

export const AttachmentInfo = ({
	showMediaType = false,
	className,
	...props
}: AttachmentInfoProps) => {
	const { data, variant } = useAttachmentContext()
	if (variant === 'grid') return null
	const label = getAttachmentLabel(data)
	const mediaType = data.type === 'file' ? data.mediaType : undefined

	return (
		<div className={cn('min-w-0 flex-1', className)} {...props}>
			<span className="block truncate font-medium text-xs" title={label}>
				{label}
			</span>
			{showMediaType && mediaType && (
				<span className="block truncate text-[11px] text-muted-foreground" title={mediaType}>
					{mediaType}
				</span>
			)}
		</div>
	)
}

export type AttachmentRemoveProps = ComponentProps<typeof Button> & {
	label?: string
}

export const AttachmentRemove = ({
	label = 'Remove attachment',
	className,
	onClick,
	...props
}: AttachmentRemoveProps) => {
	const { onRemove, variant } = useAttachmentContext()

	const handleClick = useCallback(
		(e: React.MouseEvent<HTMLButtonElement>) => {
			e.stopPropagation()
			onClick?.(e)
			onRemove?.()
		},
		[onClick, onRemove],
	)

	if (!onRemove) return null

	return (
		<Button
			aria-label={label}
			className={cn(
				variant === 'grid'
					? 'absolute top-1 right-1 size-6 rounded-full bg-background/80 p-0 opacity-0 backdrop-blur-xs transition-opacity group-hover:opacity-100'
					: 'size-5 shrink-0 rounded-full p-0 text-muted-foreground hover:text-foreground',
				className,
			)}
			onClick={handleClick}
			size="icon"
			type="button"
			variant="ghost"
			{...props}
		>
			<XIcon className="size-3" />
		</Button>
	)
}

export type AttachmentHoverCardProps = ComponentProps<typeof HoverCard>

export const AttachmentHoverCard = ({
	openDelay = 200,
	closeDelay = 100,
	...props
}: AttachmentHoverCardProps) => (
	<HoverCard closeDelay={closeDelay} openDelay={openDelay} {...props} />
)

export type AttachmentHoverCardTriggerProps = ComponentProps<typeof HoverCardTrigger>

export const AttachmentHoverCardTrigger = (props: AttachmentHoverCardTriggerProps) => (
	<HoverCardTrigger {...props} />
)

export type AttachmentHoverCardContentProps = ComponentProps<typeof HoverCardContent>

export const AttachmentHoverCardContent = ({
	className,
	...props
}: AttachmentHoverCardContentProps) => (
	<HoverCardContent className={cn('w-auto max-w-xs p-2', className)} {...props} />
)

export type AttachmentEmptyProps = HTMLAttributes<HTMLDivElement>

export const AttachmentEmpty = ({ className, children, ...props }: AttachmentEmptyProps) => (
	<div className={cn('py-4 text-center text-muted-foreground text-xs', className)} {...props}>
		{children ?? 'No attachments'}
	</div>
)
