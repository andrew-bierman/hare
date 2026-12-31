// An agent's settings: one TanStack Form over its AgentDefinitionV1, in tabs, with the less used fields in
// collapsible groups (settings-groups.tsx). The sections live in agent-settings/. Every picker lists the live
// catalog with prices (L5) and every effort shown is the one actually sent (L1). Save creates a version.
// Ported from Tern `src/client/settings/*` onto shadcn Tabs and Field.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { cn } from 'cn'
import { ChevronRightIcon, TriangleAlertIcon } from 'lucide-react'
import {
	lazy,
	memo,
	type ReactNode,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import { toast } from 'sonner'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { FieldSeparator } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { AdvancedGroup } from '@/components/settings-groups'
import { saveAgentRequest } from '@/lib/agent-settings'
import { orgByok, orgProviderKeysQuery } from '@/lib/byok'
import { useCapResetText } from '@/lib/local-time'
import {
	type AdvancedGroupId,
	customizedCount,
	groupHasProblem,
	locateProblems,
	problemNames,
	revealAndFocusProblem,
	SETTINGS_TABS,
	type SettingsTabId,
} from '@/lib/settings-groups'
import { BlocksSection, MemorySection } from './agent-settings/context-sections'
import { AdvancedSection, AgentSection, SpendingSection } from './agent-settings/general-sections'
import { McpSection } from './agent-settings/mcp-section'
import { ModelSection } from './agent-settings/model-section'
import { PersonaSection } from './agent-settings/persona-section'
import { SchedulesSettings } from './agent-settings/schedules-settings'
import { type RenderAdvancedGroup, useSettingsForm } from './agent-settings/settings-form'
import { SubAgentsSettings } from './agent-settings/sub-agents-section'
import { ToolsSection } from './agent-settings/tools-section'
import { VersionFormSaveBar } from './agent-settings/version-form-save-bar'
import { VoiceSection } from './agent-settings/voice-section'
import { WorkflowsSection } from './agent-settings/workflows-section'

const loadAgentFiles = () =>
	import('@/components/agent-files').then((m) => ({ default: m.AgentFiles }))
const loadAgentMemory = () =>
	import('@/components/agent-memory').then((m) => ({ default: m.AgentMemory }))
const loadAgentSkills = () =>
	import('@/components/agent-skills').then((m) => ({ default: m.AgentSkills }))
const loadAgentWebhooks = () =>
	import('@/components/agent-webhooks').then((m) => ({ default: m.AgentWebhooks }))

const AgentVersions = lazy(() =>
	import('@/components/agent-versions').then((m) => ({ default: m.AgentVersions })),
)
const AgentFiles = lazy(loadAgentFiles)
const AgentMemory = lazy(loadAgentMemory)
const AgentSkills = lazy(loadAgentSkills)
const AgentWebhooks = lazy(loadAgentWebhooks)

function preloadTabChunks(tab: SettingsTabId) {
	if (tab === 'capabilities') {
		void loadAgentMemory()
		void loadAgentSkills()
		void loadAgentFiles()
	} else if (tab === 'automations') {
		void loadAgentWebhooks()
	}
}

/** Keeps a control scrolled to by keyboard focus above the sticky save bar instead of behind it. */
const CLEAR_SAVE_BAR = '[&_:is(a,button,input,select,textarea)]:scroll-mb-20'

interface AgentSettingsFormProps {
	settings: Settings
	userId: string
	mode?: 'full' | 'compact'
	/** The tab to open on, when a link asked for one. */
	initialTab?: SettingsTabId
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
	const [tab, setTab] = useState<SettingsTabId>(props.initialTab ?? 'general')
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
	const byok = useMemo(() => orgByok(orgId, providerKeys.data), [orgId, providerKeys.data])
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
				queryClient.invalidateQueries({ queryKey: ['agents', orgId, agent.id, 'versions'] }),
			])
		},
	})
	const formRef = useRef<HTMLFormElement>(null)
	const [openGroups, setOpenGroups] = useState<ReadonlySet<AdvancedGroupId>>(new Set())
	// The side panel folds most settings under one Advanced heading.
	const [advancedOpen, setAdvancedOpen] = useState(false)
	const form = useSettingsForm({
		definition,
		save: save.mutateAsync,
		onDirtyChange,
		onInvalid: (problems) => {
			const target = locateProblems({ problems, currentTab: tab })
			revealAndFocusProblem({
				form: formRef.current,
				reveal: () => {
					onTabChange(target.tab)
					setAdvancedOpen(true)
					setOpenGroups((open) => new Set([...open, ...target.groups]))
				},
			})
		},
	})
	// Some fields keep the raw text being typed; a discard has to drop that too.
	const [discards, setDiscards] = useState(0)
	const disabled = !canEdit || save.isPending
	const compact = mode === 'compact'

	useEffect(() => {
		if (!canEdit) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return
			if (
				(event.metaKey || event.ctrlKey) &&
				!event.altKey &&
				!event.shiftKey &&
				event.key.toLowerCase() === 's'
			) {
				event.preventDefault()
				if (!form.state.isDefaultValue && !form.state.isSubmitting) {
					void form.handleSubmit()
				}
			}
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [canEdit, form])

	const handleGroupOpenChange = useCallback((group: AdvancedGroupId, open: boolean) => {
		setOpenGroups((current) => {
			if (open === current.has(group)) return current
			const next = new Set(current)
			if (open) next.add(group)
			else next.delete(group)
			return next
		})
	}, [])

	const advancedGroup: RenderAdvancedGroup = useCallback(
		({ group, children }) => (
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
						onOpenChange={(open) => handleGroupOpenChange(group, open)}
						customized={customized}
						hasProblem={hasProblem}
						disabled={disabled}
					>
						{children}
					</AdvancedGroup>
				)}
			</form.Subscribe>
		),
		[disabled, form, handleGroupOpenChange, openGroups],
	)

	const handleDiscard = useCallback(() => {
		form.reset()
		onDirtyChange(false)
		setDiscards((count) => count + 1)
	}, [form, onDirtyChange])

	const sections: VersionFormSections = {
		agent: <AgentSection form={form} disabled={disabled} compact={compact} />,
		persona: <PersonaSection form={form} disabled={disabled} agentId={agent.id} />,
		model: (
			<ModelSection
				form={form}
				disabled={disabled}
				compact={compact}
				options={options}
				byok={byok}
				advancedGroup={advancedGroup}
			/>
		),
		spending: (
			<SpendingSection
				form={form}
				disabled={disabled}
				advancedGroup={advancedGroup}
				capResetText={capResetText}
			/>
		),
		advanced: (
			<AdvancedSection
				form={form}
				disabled={disabled}
				advancedGroup={advancedGroup}
				discards={discards}
				chatModels={options.chat}
				subrequestBudget={settings.subrequestBudget}
			/>
		),
		blocks: <BlocksSection form={form} disabled={disabled} compact={compact} />,
		tools: (
			<ToolsSection
				form={form}
				disabled={disabled}
				compact={compact}
				advancedGroup={advancedGroup}
			/>
		),
		voice: (
			<VoiceSection
				form={form}
				disabled={disabled}
				compact={compact}
				options={options}
				byok={byok}
				advancedGroup={advancedGroup}
			/>
		),
		mcp: (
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
		),
		subAgents: (
			<SubAgentsSettings
				form={form}
				disabled={disabled}
				agent={agent}
				discards={discards}
				advancedGroup={advancedGroup}
			/>
		),
		memory: (
			<MemorySection
				form={form}
				disabled={disabled}
				advancedGroup={advancedGroup}
				chatModels={options.chat}
			/>
		),
		schedules: (
			<SchedulesSettings
				form={form}
				disabled={disabled}
				agent={agent}
				definition={definition}
				userId={userId}
				canEdit={canEdit}
				advancedGroup={advancedGroup}
			/>
		),
		workflows: (
			<WorkflowsSection
				key={discards}
				form={form}
				disabled={disabled}
				agentId={agent.id}
				hasSavedWorkflows={definition.workflows.length > 0}
			/>
		),
	}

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
			<VersionFormBody
				compact={compact}
				advancedOpen={advancedOpen}
				onAdvancedOpenChange={setAdvancedOpen}
				tab={tab}
				onTabChange={onTabChange}
				sections={sections}
				agentId={agent.id}
				orgId={orgId}
				userId={userId}
				canEdit={canEdit}
				definition={definition}
			/>
			<VersionFormSaveBar
				form={form}
				canEdit={canEdit}
				versionNumber={agent.versionNumber}
				newerVersion={newerVersion}
				saveError={save.error}
				onDiscard={handleDiscard}
			/>
		</form>
	)
}

interface VersionFormSections {
	agent: ReactNode
	persona: ReactNode
	model: ReactNode
	spending: ReactNode
	advanced: ReactNode
	blocks: ReactNode
	tools: ReactNode
	voice: ReactNode
	mcp: ReactNode
	subAgents: ReactNode
	memory: ReactNode
	schedules: ReactNode
	workflows: ReactNode
}

const VersionFormBody = memo(function VersionFormBody({
	compact,
	advancedOpen,
	onAdvancedOpenChange,
	tab,
	onTabChange,
	sections,
	agentId,
	orgId,
	userId,
	canEdit,
	definition,
}: {
	compact: boolean
	advancedOpen: boolean
	onAdvancedOpenChange: (open: boolean) => void
	tab: SettingsTabId
	onTabChange: (tab: SettingsTabId) => void
	sections: VersionFormSections
	agentId: string
	orgId: string
	userId: string
	canEdit: boolean
	definition: AgentDefinition
}) {
	if (compact) {
		return (
			<div className={cn('flex flex-col gap-6', CLEAR_SAVE_BAR)}>
				{sections.agent}
				<FieldSeparator />
				{sections.persona}
				<Collapsible open={advancedOpen} onOpenChange={onAdvancedOpenChange}>
					<CollapsibleTrigger asChild>
						<Button type="button" variant="ghost" className="group -ml-2 self-start">
							Advanced
							<ChevronRightIcon className="transition-transform group-data-[state=open]:rotate-90" />
						</Button>
					</CollapsibleTrigger>
					{/* Mounted while closed, so a failed save can still find its field. */}
					<CollapsibleContent
						forceMount
						className="flex flex-col gap-6 pt-4 data-[state=closed]:hidden"
					>
						{sections.model}
						<FieldSeparator />
						{sections.tools}
						<FieldSeparator />
						{sections.mcp}
						<FieldSeparator />
						{sections.blocks}
						<FieldSeparator />
						{sections.voice}
					</CollapsibleContent>
				</Collapsible>
			</div>
		)
	}
	return (
		<Tabs
			value={tab}
			onValueChange={(next) => onTabChange(next as SettingsTabId)}
			className={cn('gap-6', CLEAR_SAVE_BAR)}
		>
			<TabsList className="h-auto min-h-8 w-full flex-wrap group-data-horizontal/tabs:h-auto">
				{SETTINGS_TABS.map(({ id, label }) => (
					<TabsTrigger
						key={id}
						value={id}
						// Five tabs share a phone's width.
						className="max-sm:px-0.5 max-sm:text-xs"
						onMouseEnter={() => preloadTabChunks(id)}
						onFocus={() => preloadTabChunks(id)}
					>
						{label}
					</TabsTrigger>
				))}
			</TabsList>
			<TabsContent value="general" className="flex flex-col gap-6">
				{sections.agent}
				<FieldSeparator />
				{sections.persona}
				<FieldSeparator />
				<Suspense fallback={<Skeleton className="h-32 w-full" />}>
					<AgentVersions orgId={orgId} agentId={agentId} canEdit={canEdit} />
				</Suspense>
			</TabsContent>
			<TabsContent value="advanced" className="flex flex-col gap-6">
				{sections.model}
				<FieldSeparator />
				{sections.spending}
				<FieldSeparator />
				{sections.advanced}
			</TabsContent>
			<TabsContent value="capabilities" className="flex flex-col gap-6">
				{sections.tools}
				<FieldSeparator />
				{sections.mcp}
				<FieldSeparator />
				{sections.subAgents}
				<FieldSeparator />
				{sections.memory}
				<Suspense fallback={<Skeleton className="h-32 w-full" />}>
					<AgentMemory
						agentId={agentId}
						userId={userId}
						enabled={definition.memory.enabled}
						maxTokens={definition.memory.maxTokens}
					/>
					<FieldSeparator />
					<AgentSkills orgId={orgId} agentId={agentId} canEdit={canEdit} />
					<FieldSeparator />
					<AgentFiles orgId={orgId} agentId={agentId} />
				</Suspense>
				<FieldSeparator />
				{sections.blocks}
			</TabsContent>
			<TabsContent value="voice">{sections.voice}</TabsContent>
			<TabsContent value="automations" className="flex flex-col gap-6">
				{sections.workflows}
				<FieldSeparator />
				{sections.schedules}
				<FieldSeparator />
				<Suspense fallback={<Skeleton className="h-32 w-full" />}>
					<AgentWebhooks
						orgId={orgId}
						agentId={agentId}
						canEdit={canEdit}
						workflow={
							definition.workflows.find((workflow) => workflow.triggers.webhook)?.name ?? null
						}
					/>
				</Suspense>
			</TabsContent>
		</Tabs>
	)
})
