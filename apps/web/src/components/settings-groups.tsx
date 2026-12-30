// Visual shells for agent settings sections and collapsible advanced groups.
import { ChevronDownIcon } from 'lucide-react'
import { memo } from 'react'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field'
import { ADVANCED_GROUPS, type AdvancedGroupId } from '@/lib/settings-groups'

/** One settings section: a legend, a one-line description and evenly spaced fields. */
export const SettingsSection = memo(function SettingsSection({
	title,
	description,
	disabled,
	footer,
	children,
}: {
	title: string
	description: string
	disabled?: boolean
	/** Shown below the fieldset and never disabled by it, so read-only members can still open groups. */
	footer?: React.ReactNode
	children?: React.ReactNode
}) {
	return (
		<div className="flex flex-col gap-5">
			<FieldSet disabled={disabled}>
				<FieldLegend>{title}</FieldLegend>
				<FieldDescription>{description}</FieldDescription>
				{children && <FieldGroup>{children}</FieldGroup>}
			</FieldSet>
			{footer}
		</div>
	)
})

/**
 * A collapsible group of less used settings. Its fields stay mounted while closed, so a half-typed value
 * survives closing it, and the closed header says when something inside was changed or needs fixing.
 */
export const AdvancedGroup = memo(function AdvancedGroup({
	group,
	open,
	onOpenChange,
	customized,
	hasProblem,
	disabled,
	children,
}: {
	group: AdvancedGroupId
	open: boolean
	onOpenChange: (open: boolean) => void
	customized: number
	hasProblem: boolean
	disabled: boolean
	children: React.ReactNode
}) {
	const { title, summary } = ADVANCED_GROUPS[group]
	return (
		<Collapsible
			open={open}
			onOpenChange={onOpenChange}
			className="rounded-lg border"
			data-advanced-group={group}
		>
			<CollapsibleTrigger className="group/trigger flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50">
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="font-medium text-sm">{title}</span>
					<span className="text-muted-foreground text-sm">{summary}</span>
				</span>
				{hasProblem ? (
					<Badge variant="destructive">Needs fixing</Badge>
				) : (
					customized > 0 && <Badge variant="secondary">{customized} customized</Badge>
				)}
				<ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]/trigger:rotate-180" />
			</CollapsibleTrigger>
			<CollapsibleContent forceMount className="border-t p-3 data-[state=closed]:hidden sm:p-4">
				<FieldSet disabled={disabled} aria-label={title}>
					<FieldGroup>{children}</FieldGroup>
				</FieldSet>
			</CollapsibleContent>
		</Collapsible>
	)
})
