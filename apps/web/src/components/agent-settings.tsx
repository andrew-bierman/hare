// An agent's settings: one TanStack Form over its AgentDefinitionV1, in tabs, with the less used fields in
// collapsible groups (settings-groups.tsx). The sections live in agent-settings/. Every picker lists the live
// catalog with prices (L5) and every effort shown is the one actually sent (L1). Save creates a version.
// Ported from Tern `src/client/settings/*` onto shadcn Tabs and Field.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { useStore } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { cn } from 'cn'
import { TriangleAlertIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AgentFiles } from '@/components/agent-files'
import { AgentMemory } from '@/components/agent-memory'
import { AgentSkills } from '@/components/agent-skills'
import { AgentWebhooks } from '@/components/agent-webhooks'
import { useCapResetText } from '@/components/local-time'
import {
	AdvancedGroup,
	type AdvancedGroupId,
	customizedCount,
	groupHasProblem,
	locateProblems,
	problemNames,
	revealAndFocusProblem,
	SETTINGS_TABS,
	type SettingsTabId,
} from '@/components/settings-groups'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldSeparator } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { saveAgentRequest } from '@/lib/agent-settings'
import { orgByok, orgProviderKeysQuery } from '@/lib/byok'
import { BlocksSection, MemorySection } from './agent-settings/context-sections'
import { AdvancedSection, AgentSection, SpendingSection } from './agent-settings/general-sections'
import { McpSection } from './agent-settings/mcp-section'
import { ModelSection } from './agent-settings/model-section'
import { SchedulesSettings } from './agent-settings/schedules-settings'
import { type RenderAdvancedGroup, useSettingsForm } from './agent-settings/settings-form'
import { SubAgentsSettings } from './agent-settings/sub-agents-section'
import { ToolsSection } from './agent-settings/tools-section'
import { VoiceSection } from './agent-settings/voice-section'
import { WorkflowsSection } from './agent-settings/workflows-section'

/** Keeps a control scrolled to by keyboard focus above the sticky save bar instead of behind it. */
const CLEAR_SAVE_BAR = '[&_:is(a,button,input,select,textarea)]:scroll-mb-20'

interface AgentSettingsFormProps {
	settings: Settings
	userId: string
	mode?: 'full' | 'compact'
}

/**
 * The settings form, opened on one saved version. A newer version (another member or tab saved it)
 * replaces the form, unless it holds unsaved edits: those stay, with a warning, until saved or discarded.
 * Key it by agent: two agents can be on the same version number.
 */
export function AgentSettingsForm(props: AgentSettingsFormProps) {
	const { settings } = props
	const [opened, setOpened] = useState(settings)
	const [dirty, setDirty] = useState(false)
	// Kept here so that a save, which opens the new version, stays on the tab.
	const [tab, setTab] = useState<SettingsTabId>('general')
	const outdated = settings.agent.versionNumber !== opened.agent.versionNumber
	if (outdated && !dirty) setOpened(settings)
	return (
		<VersionForm
			{...props}
			key={opened.agent.versionNumber}
			settings={outdated ? opened : settings}
			newerVersion={outdated ? settings.agent.versionNumber : null}
			onDirtyChange={setDirty}
			tab={tab}
			onTabChange={setTab}
		/>
	)
}

function VersionForm({
	settings,
	userId,
	mode = 'full',
	newerVersion,
	onDirtyChange,
	tab,
	onTabChange,
}: AgentSettingsFormProps & {
	/** The agent's current version, when it moved on from the one these edits started from. */
	newerVersion: number | null
	onDirtyChange: (dirty: boolean) => void
	tab: SettingsTabId
	onTabChange: (tab: SettingsTabId) => void
}) {
	const { agent, definition, options, canEdit } = settings
	const { session } = useRouteContext({ from: '/_app' })
	const orgId = session.session.activeOrganizationId ?? ''
	const providerKeys = useQuery(orgProviderKeysQuery(orgId))
	const byok = orgByok(orgId, providerKeys.data)
	const capResetText = useCapResetText(settings.orgTimezone)
	const queryClient = useQueryClient()
	const save = useMutation({
		mutationFn: (def: AgentDefinition) => saveAgentRequest(orgId, agent.id, def),
		onSuccess: async ({ versionNumber }) => {
			toast.success(`Saved version ${versionNumber}`)
			// Nothing is left to protect, so the refetch below may replace the form.
			onDirtyChange(false)
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ['agents'] }),
				queryClient.invalidateQueries({ queryKey: ['agents', orgId, agent.id, 'settings'] }),
			])
		},
	})
	const formRef = useRef<HTMLFormElement>(null)
	const [openGroups, setOpenGroups] = useState<ReadonlySet<AdvancedGroupId>>(new Set())
	const form = useSettingsForm({
		definition,
		save: save.mutateAsync,
		onInvalid: (problems) => {
			const target = locateProblems({ problems, currentTab: tab })
			revealAndFocusProblem({
				form: formRef.current,
				reveal: () => {
					onTabChange(target.tab)
					setOpenGroups((open) => new Set([...open, ...target.groups]))
				},
			})
		},
	})
	const dirty = useStore(form.store, (s) => !s.isDefaultValue)
	useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])
	// Some fields keep the raw text being typed; a discard has to drop that too.
	const [discards, setDiscards] = useState(0)
	const disabled = !canEdit || save.isPending
	const compact = mode === 'compact'

	const advancedGroup: RenderAdvancedGroup = ({ group, children }) => (
		<form.Subscribe
			selector={(s) => ({
				customized: customizedCount({ definition: s.values, group }),
				hasProblem: groupHasProblem({ group, problems: problemNames(s.fieldMeta) }),
			})}
		>
			{({ customized, hasProblem }) => (
				<AdvancedGroup
					group={group}
					open={openGroups.has(group)}
					onOpenChange={(open) =>
						setOpenGroups((current) => {
							const next = new Set(current)
							if (open) next.add(group)
							else next.delete(group)
							return next
						})
					}
					customized={customized}
					hasProblem={hasProblem}
					disabled={disabled}
				>
					{children}
				</AdvancedGroup>
			)}
		</form.Subscribe>
	)

	const agentSection = <AgentSection form={form} disabled={disabled} compact={compact} />
	const modelSection = (
		<ModelSection
			form={form}
			disabled={disabled}
			compact={compact}
			options={options}
			byok={byok}
			advancedGroup={advancedGroup}
		/>
	)
	const spendingSection = (
		<SpendingSection
			form={form}
			disabled={disabled}
			advancedGroup={advancedGroup}
			capResetText={capResetText}
		/>
	)
	const advancedSection = (
		<AdvancedSection
			form={form}
			disabled={disabled}
			advancedGroup={advancedGroup}
			discards={discards}
		/>
	)
	const blocksSection = <BlocksSection form={form} disabled={disabled} compact={compact} />
	const toolsSection = (
		<ToolsSection form={form} disabled={disabled} compact={compact} advancedGroup={advancedGroup} />
	)
	const voiceSection = (
		<VoiceSection
			form={form}
			disabled={disabled}
			compact={compact}
			options={options}
			byok={byok}
			advancedGroup={advancedGroup}
		/>
	)
	const mcpSection = (
		<McpSection
			form={form}
			disabled={disabled}
			agent={agent}
			definition={definition}
			userId={userId}
			orgId={orgId}
			canEdit={canEdit}
			advancedGroup={advancedGroup}
		/>
	)
	const subAgentsSection = (
		<SubAgentsSettings
			form={form}
			disabled={disabled}
			agent={agent}
			discards={discards}
			advancedGroup={advancedGroup}
		/>
	)
	const memorySection = (
		<MemorySection form={form} disabled={disabled} advancedGroup={advancedGroup} />
	)
	const schedulesSection = (
		<SchedulesSettings
			form={form}
			disabled={disabled}
			agent={agent}
			definition={definition}
			userId={userId}
			canEdit={canEdit}
			advancedGroup={advancedGroup}
		/>
	)
	const workflowsSection = (
		<WorkflowsSection
			key={discards}
			form={form}
			disabled={disabled}
			agentId={agent.id}
			hasSavedWorkflows={definition.workflows.length > 0}
		/>
	)
	return (
		<form
			ref={formRef}
			className="flex flex-col gap-6"
			onSubmit={(e) => {
				e.preventDefault()
				void form.handleSubmit()
			}}
		>
			{!canEdit && (
				<Alert>
					<TriangleAlertIcon />
					<AlertDescription>
						Only owners and admins can change this agent. You can still edit your own memory.
					</AlertDescription>
				</Alert>
			)}
			{compact ? (
				<div className={cn('flex flex-col gap-6', CLEAR_SAVE_BAR)}>
					{agentSection}
					<FieldSeparator />
					{modelSection}
					<FieldSeparator />
					{toolsSection}
					<FieldSeparator />
					{mcpSection}
					<FieldSeparator />
					{blocksSection}
					<FieldSeparator />
					{voiceSection}
				</div>
			) : (
				<Tabs
					value={tab}
					onValueChange={(next) => onTabChange(next as SettingsTabId)}
					className={cn('gap-6', CLEAR_SAVE_BAR)}
				>
					<TabsList className="w-full">
						{SETTINGS_TABS.map(({ id, label }) => (
							<TabsTrigger key={id} value={id}>
								{label}
							</TabsTrigger>
						))}
					</TabsList>
					<TabsContent value="general" className="flex flex-col gap-6">
						{agentSection}
						<FieldSeparator />
						{modelSection}
						<FieldSeparator />
						{spendingSection}
						<FieldSeparator />
						{advancedSection}
					</TabsContent>
					<TabsContent value="capabilities" className="flex flex-col gap-6">
						{toolsSection}
						<FieldSeparator />
						{mcpSection}
						<FieldSeparator />
						{subAgentsSection}
						<FieldSeparator />
						{memorySection}
						<AgentMemory agentId={agent.id} userId={userId} enabled={definition.memory.enabled} />
						<FieldSeparator />
						<AgentSkills orgId={orgId} agentId={agent.id} canEdit={canEdit} />
						<FieldSeparator />
						<AgentFiles orgId={orgId} agentId={agent.id} />
						<FieldSeparator />
						{blocksSection}
					</TabsContent>
					<TabsContent value="voice">{voiceSection}</TabsContent>
					<TabsContent value="automations" className="flex flex-col gap-6">
						{workflowsSection}
						<FieldSeparator />
						{schedulesSection}
						<FieldSeparator />
						<AgentWebhooks
							orgId={orgId}
							agentId={agent.id}
							canEdit={canEdit}
							workflow={
								definition.workflows.find((workflow) => workflow.triggers.webhook)?.name ?? null
							}
						/>
					</TabsContent>
				</Tabs>
			)}

			{/* Sticks to the bottom of the nearest scroller: the document on the settings page, the pane's
			    ScrollArea in chat. Both containers leave the bottom padding to this bar. */}
			<div className="sticky bottom-0 z-10 -mx-4 flex flex-col gap-3 border-t bg-background px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] in-data-[slot=sheet-content]:bg-popover">
				{newerVersion !== null && (
					<Alert>
						<TriangleAlertIcon />
						<AlertDescription>
							Version {newerVersion} was saved while you were editing. Save replaces it with your
							copy; Discard drops your edits and loads it.
						</AlertDescription>
					</Alert>
				)}
				{save.error && (
					<Alert variant="destructive">
						<TriangleAlertIcon />
						<AlertDescription className="max-h-24 overflow-y-auto">
							{save.error.message}
						</AlertDescription>
					</Alert>
				)}
				<form.Subscribe
					selector={(s) =>
						[problemNames(s.fieldMeta).length, s.isDefaultValue, s.isSubmitting] as const
					}
				>
					{([problems, unchanged, submitting]) => (
						<Field orientation="horizontal" className="flex-wrap">
							<Button type="submit" disabled={!canEdit || unchanged || submitting}>
								{submitting && <Spinner />}
								Save
							</Button>
							<Button
								type="button"
								variant="outline"
								disabled={unchanged || submitting}
								onClick={() => {
									form.reset()
									setDiscards((count) => count + 1)
								}}
							>
								Discard
							</Button>
							{problems > 0 ? (
								<span className="text-destructive text-sm">
									{problems === 1 ? '1 setting needs' : `${problems} settings need`} fixing
								</span>
							) : (
								agent.versionNumber !== null && (
									<Badge variant="secondary">Version {agent.versionNumber}</Badge>
								)
							)}
						</Field>
					)}
				</form.Subscribe>
			</div>
		</form>
	)
}
