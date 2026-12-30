'use client'

import type { DynamicToolUIPart, ToolUIPart } from 'ai'
import {
	CheckCircleIcon,
	ChevronDownIcon,
	CircleIcon,
	ClockIcon,
	WrenchIcon,
	XCircleIcon,
} from 'lucide-react'
import { type ComponentProps, isValidElement, memo, type ReactNode, useMemo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { classifyToolOutput, safeFormatToolJson } from '@/lib/ai-elements-ux'
import { cn } from '@/lib/utils'

import { CodeBlock } from './code-block'

export type ToolProps = ComponentProps<typeof Collapsible>

export const Tool = ({ className, ...props }: ToolProps) => (
	<Collapsible
		className={cn('group not-prose mb-4 w-full rounded-md border', className)}
		{...props}
	/>
)

export type ToolPart = ToolUIPart | DynamicToolUIPart

export type ToolHeaderProps = {
	title?: string
	className?: string
} & (
	| { type: ToolUIPart['type']; state: ToolUIPart['state']; toolName?: never }
	| {
			type: DynamicToolUIPart['type']
			state: DynamicToolUIPart['state']
			toolName: string
	  }
)

const statusLabels: Record<ToolPart['state'], string> = {
	'approval-requested': 'Awaiting Approval',
	'approval-responded': 'Responded',
	'input-available': 'Running',
	'input-streaming': 'Pending',
	'output-available': 'Completed',
	'output-denied': 'Denied',
	'output-error': 'Error',
}

const statusIcons: Record<ToolPart['state'], ReactNode> = {
	'approval-requested': <ClockIcon className="size-4 text-yellow-600" />,
	'approval-responded': <CheckCircleIcon className="size-4 text-blue-600" />,
	'input-available': <ClockIcon className="size-4 animate-pulse" />,
	'input-streaming': <CircleIcon className="size-4" />,
	'output-available': <CheckCircleIcon className="size-4 text-green-600" />,
	'output-denied': <XCircleIcon className="size-4 text-orange-600" />,
	'output-error': <XCircleIcon className="size-4 text-red-600" />,
}

export const getStatusBadge = (status: ToolPart['state']) => (
	<Badge className="gap-1.5 rounded-full text-xs" variant="secondary">
		{statusIcons[status]}
		{statusLabels[status]}
	</Badge>
)

export const ToolHeader = memo(function ToolHeader({
	className,
	title,
	type,
	state,
	toolName,
	...props
}: ToolHeaderProps) {
	const derivedName = type === 'dynamic-tool' ? toolName : type.split('-').slice(1).join('-')

	return (
		<CollapsibleTrigger
			className={cn('flex w-full items-center justify-between gap-4 p-3', className)}
			{...props}
		>
			<div className="flex min-w-0 flex-1 items-center gap-2">
				<WrenchIcon className="size-4 shrink-0 text-muted-foreground" />
				<span className="truncate font-medium text-sm">{title ?? derivedName}</span>
				{getStatusBadge(state)}
			</div>
			<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
		</CollapsibleTrigger>
	)
})

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
	<CollapsibleContent
		className={cn(
			'data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:slide-in-from-top-2 space-y-4 p-4 text-popover-foreground outline-none data-[state=closed]:animate-out data-[state=open]:animate-in',
			className,
		)}
		{...props}
	/>
)

export type ToolInputProps = ComponentProps<'div'> & {
	input: ToolPart['input']
}

export const ToolInput = memo(function ToolInput({ className, input, ...props }: ToolInputProps) {
	const formattedInput = useMemo(() => safeFormatToolJson(input), [input])
	return (
		<div className={cn('space-y-2 overflow-hidden', className)} {...props}>
			<h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
				Parameters
			</h4>
			<div className="rounded-md bg-muted/50">
				<CodeBlock code={formattedInput} language="json" />
			</div>
		</div>
	)
})

export type ToolOutputProps = ComponentProps<'div'> & {
	output: ToolPart['output']
	errorText: ToolPart['errorText']
}

export const ToolOutput = memo(function ToolOutput({
	className,
	output,
	errorText,
	...props
}: ToolOutputProps) {
	const isReactNode = isValidElement(output)
	const classified = useMemo(
		() => (isReactNode ? null : classifyToolOutput(output)),
		[isReactNode, output],
	)

	if (!(output || errorText)) {
		return null
	}

	let Output: ReactNode = null
	if (isReactNode) {
		Output = <div>{output}</div>
	} else if (classified?.mode === 'code') {
		Output = <CodeBlock code={classified.text} language={classified.language} />
	} else if (classified?.mode === 'plain') {
		Output = (
			<pre
				className="whitespace-pre-wrap break-words p-3 font-mono text-xs leading-relaxed"
				data-tool-output-plain
			>
				{classified.text}
			</pre>
		)
	}

	return (
		<div className={cn('space-y-2', className)} {...props}>
			<h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
				{errorText ? 'Error' : 'Result'}
			</h4>
			<div
				className={cn(
					'overflow-x-auto rounded-md text-xs [&_table]:w-full',
					errorText ? 'bg-destructive/10 text-destructive' : 'bg-muted/50 text-foreground',
				)}
			>
				{errorText && <div className="p-3">{errorText}</div>}
				{Output}
			</div>
		</div>
	)
})
