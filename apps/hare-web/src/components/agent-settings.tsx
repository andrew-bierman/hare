// An agent's settings: one TanStack Form over its AgentDefinitionV1, in tabs, with the less used fields in
// collapsible groups (settings-groups.tsx). Every picker lists the live
// catalog with prices (L5) and every effort shown is the one actually sent (L1). Save creates a version.
// Ported from Tern `src/client/settings/*` onto shadcn Tabs and Field.
import {
	type AgentDefinition,
	byokProviderOf,
	compactionSummary,
	effectiveCompaction,
	effectiveEffort,
	effectivePromptCaching,
	effectiveSampling,
	GEMINI_LIVE_STT_BILLING,
	GEMINI_LIVE_STT_KEY_NEEDED,
	isModelId,
	maskEndpointCredentials,
	type McpApprovalMode,
	type McpElicitationMode,
	mcpApprovalHint,
	type McpTransportType,
	MCP_TRANSPORT_TYPES,
	ModelProviderOptions,
	otlpEndpointProblem,
	promptCachingLabel,
	type ToolApprovalGroup,
} from '@hare/definition'
import {
	effectiveEventCeilingUsd,
	GEMINI_LIVE_STT_MODEL_ID,
	responseSchemaProblem,
	supportsStructuredOutput,
} from '@hare/kit/browser'
import { useStore } from '@tanstack/react-form'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly, useRouteContext } from '@tanstack/react-router'
import { cn } from 'cn'
import {
	CheckIcon,
	ChevronsUpDownIcon,
	PlusIcon,
	Trash2Icon,
	TriangleAlertIcon,
} from 'lucide-react'
import { type ReactNode, Suspense, useEffect, useId, useRef, useState } from 'react'
import { toast } from 'sonner'
import { AgentMemory } from '@/components/agent-memory'
import { AgentWebhooks } from '@/components/agent-webhooks'
import { BrowserEngineField } from '@/components/browser-engine-field'
import { McpConnection } from '@/components/mcp-connections'
import { McpHeaderSecretControl } from '@/components/mcp-header-secrets'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { SchedulesSection } from '@/components/schedules-section'
import { SwitchFieldView, useAppForm } from '@/components/settings-fields'
import {
	AdvancedGroup,
	type AdvancedGroupId,
	customizedCount,
	groupHasProblem,
	locateProblems,
	problemMessage,
	problemNames,
	revealAndFocusProblem,
	SETTINGS_TABS,
	SettingsSection,
	type SettingsTabId,
} from '@/components/settings-groups'
import { useCapResetText } from '@/components/local-time'
import { customModelCandidate, isByokCustomModel, orgProviderKeysQuery } from '@/lib/byok'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from '@/components/ui/command'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldSeparator,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from '@/components/ui/item'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { agentsQuery } from '@/lib/agent-queries'
import { LOOP_FIELDS, MEDIA_EVICTION_FIELD } from '@/lib/agent-loop-settings'
import {
	ANTHROPIC_THINKING_BUDGET_MAX,
	ANTHROPIC_THINKING_BUDGET_MIN,
	GOOGLE_THINKING_BUDGET_MAX,
	GOOGLE_THINKING_BUDGET_MIN,
	MAX_STOP_SEQUENCES,
	normalizeStopSequences,
	OPENAI_TEXT_VERBOSITY_LEVELS,
	PROVIDER_OPTIONS_FIELD_NAME,
	PROVIDER_OPTIONS_HINT,
	providerOptionsFieldErrors,
	providerOptionsVendor,
	STOP_SEQUENCES_HINT,
	stopSequenceProblem,
} from '@/lib/agent-sampling'
import { saveAgentRequest } from '@/lib/agent-settings'
import { validateAgentDefinition } from '@/lib/agent-settings-validation'
import { modelSourceLabel } from '@/lib/model-source'
import {
	MILESTONE_MODE_OPTIONS,
	milestoneMode,
	milestoneNamesText,
	type MilestoneMode,
	setMilestoneMode,
	setMilestoneNames,
	type SubAgentEntry,
} from '@/lib/sub-agent-milestones'
import {
	CONTEXT_BLOCK_LABEL_HINT,
	MAX_CONTEXT_BLOCKS,
	nextContextBlock,
} from '@/lib/context-blocks'
import { effortLabel, PROVIDER_DEFAULT_TEXT } from '@hare/definition'
import type { AgentSettings as Settings } from '@hare/core'
import { formatMicroUsd, formatTokenPrice, mcpConnectTimeoutEffective } from '@/lib/format'
import { callQuery, HareAgentProvider, useHareAgent } from '@/lib/hare-chat'
import {
	keytermProblem,
	keytermsEffectiveLabel,
	keytermsLimitProblem,
	MAX_KEYTERM_CHARS,
	MAX_KEYTERMS,
	parseKeyterms,
} from '@/lib/voice-keyterms'

type ChatModel = Settings['options']['chat'][number]
type VoiceModel = Settings['options']['tts'][number]

function contextText(tokens: number | null) {
	if (!tokens) return null
	return tokens >= 1_000_000
		? `${Number((tokens / 1_000_000).toFixed(1))}M context`
		: `${Math.round(tokens / 1000)}K context`
}

const chatDetails = (m: ChatModel) =>
	[modelSourceLabel(m.id), formatTokenPrice(m.price), contextText(m.contextWindow)]
		.filter(Boolean)
		.join(' · ')

/** "$0.015 per 1k characters", whose key the model runs on, or "Price not listed". */
function voicePrice(m: VoiceModel) {
	if (m.id === GEMINI_LIVE_STT_MODEL_ID) return GEMINI_LIVE_STT_BILLING
	const prices = Object.entries(m.price).map(([unit, micro]) => `${formatMicroUsd(micro)} ${unit}`)
	return prices.join(', ') || 'Price not listed'
}

function ResponseSchemaField({
	value,
	onChange,
	modelId,
	fallbackId,
	disabled,
}: {
	value: Record<string, unknown> | null
	onChange: (next: Record<string, unknown> | null) => void
	modelId: string
	fallbackId: string
	disabled: boolean
}) {
	const id = useId()
	const [draft, setDraft] = useState<string>(() => (value ? JSON.stringify(value, null, 2) : ''))
	const [error, setError] = useState<string | null>(null)
	const unsupportedModel =
		value !== null
			? !supportsStructuredOutput(modelId)
				? modelId
				: !supportsStructuredOutput(fallbackId)
					? fallbackId
					: null
			: null

	function handleChange(text: string) {
		setDraft(text)
		const trimmed = text.trim()
		if (trimmed === '') {
			setError(null)
			onChange(null)
			return
		}
		let parsed: unknown
		try {
			parsed = JSON.parse(trimmed)
		} catch (e) {
			setError(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`)
			return
		}
		const problem = responseSchemaProblem(parsed)
		if (problem) {
			setError(problem)
			return
		}
		setError(null)
		onChange(parsed as Record<string, unknown>)
	}

	return (
		<Field>
			<FieldLabel htmlFor={id}>Response schema (JSON Schema)</FieldLabel>
			<Textarea
				id={id}
				value={draft}
				onChange={(e) => handleChange(e.target.value)}
				disabled={disabled}
				rows={6}
				className="font-mono md:text-xs"
				placeholder='{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"],"additionalProperties":false}'
			/>
			<FieldDescription>
				Draft 2020-12 or draft-07, root object or array, up to 16 KiB. Leave empty to turn it off.
			</FieldDescription>
			<FieldDescription className="font-medium text-foreground/80">
				{value === null
					? 'Effective: Off (all turns return plain text).'
					: 'Effective: On for scheduled, webhook event, API, and sub-agent turns · Chat and voice stay plain text.'}
			</FieldDescription>
			{error && <FieldError>{error}</FieldError>}
			{unsupportedModel && (
				<Alert>
					<TriangleAlertIcon />
					<AlertDescription>
						{unsupportedModel} does not support structured output. Choose a different model before
						saving.
					</AlertDescription>
				</Alert>
			)}
		</Field>
	)
}

export interface StopSequencesFieldViewProps {
	idPrefix: string
	value: readonly string[]
	disabled?: boolean
	errors?: Array<{ message?: string }>
	onChange: (next: string[]) => void
}

/** Applies one entry's blur: trims it, or rejects (removes) it when blank after trimming. */
export function blurStopSequenceEntry(
	entries: readonly string[],
	index: number,
	raw: string,
): string[] {
	const normalized = normalizeStopSequences([raw])
	const next = [...entries]
	if (normalized.length === 0) next.splice(index, 1)
	else next[index] = normalized[0]
	return next
}

/** Presentational Stop sequences control, exported so its rendered markup can be tested without a form. */
export function StopSequencesFieldView({
	idPrefix,
	value,
	disabled = false,
	errors,
	onChange,
}: StopSequencesFieldViewProps) {
	const problems = value.map((sequence) => stopSequenceProblem(sequence))

	function replaceEntry(index: number, next: string) {
		const copy = [...value]
		copy[index] = next
		onChange(copy)
	}

	function removeEntry(index: number) {
		onChange(value.filter((_, i) => i !== index))
	}

	function blurEntry(index: number, raw: string) {
		const next = blurStopSequenceEntry(value, index, raw)
		const changed = next.length !== value.length || next.some((entry, i) => entry !== value[i])
		if (changed) onChange(next)
	}

	return (
		<div className="flex flex-col gap-2">
			<FieldLabel htmlFor={value.length > 0 ? `${idPrefix}-0` : undefined}>
				Stop sequences
			</FieldLabel>
			<FieldDescription>{STOP_SEQUENCES_HINT}</FieldDescription>
			{value.map((sequence, i) => {
				const problem = problems[i]
				const id = `${idPrefix}-${i}`
				return (
					<Field key={i} data-invalid={!!problem}>
						<FieldLabel htmlFor={id} className="sr-only">
							Stop sequence {i + 1}
						</FieldLabel>
						<div className="flex items-center gap-2">
							<Input
								id={id}
								value={sequence}
								placeholder={i === 0 ? 'e.g. STOP' : undefined}
								autoCapitalize="none"
								autoCorrect="off"
								spellCheck={false}
								aria-invalid={!!problem}
								data-problem={!!problem || undefined}
								disabled={disabled}
								onChange={(e) => replaceEntry(i, e.target.value)}
								onBlur={(e) => blurEntry(i, e.target.value)}
							/>
							<Button
								type="button"
								variant="ghost"
								size="icon"
								disabled={disabled}
								aria-label={`Remove stop sequence ${i + 1}`}
								onClick={() => removeEntry(i)}
							>
								<Trash2Icon />
							</Button>
						</div>
						{problem && <FieldError>{problem}</FieldError>}
					</Field>
				)
			})}
			<Field orientation="horizontal">
				<Button
					type="button"
					variant="outline"
					disabled={disabled || value.length >= MAX_STOP_SEQUENCES}
					onClick={() => onChange([...value, ''])}
				>
					<PlusIcon />
					Add stop sequence
				</Button>
			</Field>
			{errors && errors.length > 0 && <FieldError errors={errors} />}
		</div>
	)
}

export interface ProviderOptionsFieldViewProps {
	modelId: string
	value: AgentDefinition['model']['providerOptions']
	disabled?: boolean
	onChange: (next: AgentDefinition['model']['providerOptions']) => void
}

/** Presentational vendor provider-options control, gated by `modelProviderOf(modelId)`. */
export function ProviderOptionsFieldView({
	modelId,
	value,
	disabled = false,
	onChange,
}: ProviderOptionsFieldViewProps) {
	const vendor = providerOptionsVendor(modelId)
	const errors = providerOptionsFieldErrors(value)
	const errorFor = (path: string) => errors[`${PROVIDER_OPTIONS_FIELD_NAME}.${path}`]

	function updateAnthropic(
		patch: Partial<AgentDefinition['model']['providerOptions']['anthropic']>,
	) {
		onChange({ ...value, anthropic: { ...value.anthropic, ...patch } })
	}

	function updateOpenai(patch: Partial<AgentDefinition['model']['providerOptions']['openai']>) {
		onChange({ ...value, openai: { ...value.openai, ...patch } })
	}

	function updateGoogle(patch: Partial<AgentDefinition['model']['providerOptions']['google']>) {
		onChange({ ...value, google: { ...value.google, ...patch } })
	}

	const numberValue = (next: string): number | null => {
		const raw = next.trim()
		if (raw === '') return null
		const parsed = Number(raw)
		return Number.isFinite(parsed) ? parsed : null
	}

	const anthropicError = errorFor('anthropic.thinkingBudgetTokens')
	const parallelToolCallsError = errorFor('openai.parallelToolCalls')
	const textVerbosityError = errorFor('openai.textVerbosity')
	const googleError = errorFor('google.thinkingBudget')
	// Options of a vendor whose controls are not shown stay stored, so a bad one still has to be fixable.
	const hiddenVendor = (['anthropic', 'openai', 'google'] as const).find(
		(name) =>
			name !== vendor &&
			Object.keys(errors).some((path) => path.startsWith(`${PROVIDER_OPTIONS_FIELD_NAME}.${name}`)),
	)

	return (
		<div className="flex flex-col gap-3" data-provider-options-vendor={vendor ?? 'none'}>
			<div>
				<FieldLabel>Provider options</FieldLabel>
				<FieldDescription>{PROVIDER_OPTIONS_HINT}</FieldDescription>
			</div>
			{vendor === null && (
				<FieldDescription>
					{modelId} does not accept vendor provider options; its provider defaults apply.
				</FieldDescription>
			)}
			{vendor === 'anthropic' && (
				<Field data-invalid={!!anthropicError}>
					<FieldLabel htmlFor="provider-options-anthropic-thinkingBudgetTokens">
						Anthropic thinking budget (tokens)
					</FieldLabel>
					<Input
						id="provider-options-anthropic-thinkingBudgetTokens"
						type="number"
						inputMode="numeric"
						min={ANTHROPIC_THINKING_BUDGET_MIN}
						max={ANTHROPIC_THINKING_BUDGET_MAX}
						step={1}
						placeholder="provider-default"
						value={
							value.anthropic.thinkingBudgetTokens === null
								? ''
								: String(value.anthropic.thinkingBudgetTokens)
						}
						aria-invalid={!!anthropicError}
						data-problem={!!anthropicError || undefined}
						disabled={disabled}
						onChange={(e) => updateAnthropic({ thinkingBudgetTokens: numberValue(e.target.value) })}
					/>
					<FieldDescription>
						Extended thinking token budget for Anthropic models, 1024–64000. Leave blank for
						provider default.
					</FieldDescription>
					{anthropicError && <FieldError>{anthropicError}</FieldError>}
				</Field>
			)}
			{vendor === 'openai' && (
				<>
					<div>
						<SwitchFieldView
							id="provider-options-openai-parallelToolCalls"
							label="Parallel tool calls"
							hint="On lets OpenAI run multiple tool calls in parallel. Off disables them; reset to return to provider default."
							checked={value.openai.parallelToolCalls ?? false}
							onCheckedChange={(checked) => updateOpenai({ parallelToolCalls: checked })}
							disabled={disabled}
							invalid={!!parallelToolCallsError}
							errors={parallelToolCallsError ? [{ message: parallelToolCallsError }] : undefined}
						/>
						{value.openai.parallelToolCalls !== null && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={disabled}
								onClick={() => updateOpenai({ parallelToolCalls: null })}
							>
								Use provider default for parallel tool calls
							</Button>
						)}
					</div>
					<Field data-invalid={!!textVerbosityError}>
						<FieldLabel htmlFor="provider-options-openai-textVerbosity">
							OpenAI text verbosity
						</FieldLabel>
						<select
							id="provider-options-openai-textVerbosity"
							className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive md:text-sm dark:bg-input/30"
							value={value.openai.textVerbosity ?? ''}
							aria-invalid={!!textVerbosityError}
							data-problem={!!textVerbosityError || undefined}
							disabled={disabled}
							onChange={(e) =>
								updateOpenai({
									textVerbosity:
										e.target.value === ''
											? null
											: (e.target
													.value as AgentDefinition['model']['providerOptions']['openai']['textVerbosity']),
								})
							}
						>
							<option value="">Provider default</option>
							{OPENAI_TEXT_VERBOSITY_LEVELS.map((level) => (
								<option key={level} value={level}>
									{level.charAt(0).toUpperCase() + level.slice(1)}
								</option>
							))}
						</select>
						<FieldDescription>
							Response verbosity for OpenAI models: low, medium, or high. Leave as provider default
							to let the provider decide.
						</FieldDescription>
						{textVerbosityError && <FieldError>{textVerbosityError}</FieldError>}
					</Field>
				</>
			)}
			{vendor === 'google' && (
				<Field data-invalid={!!googleError}>
					<FieldLabel htmlFor="provider-options-google-thinkingBudget">
						Google thinking budget (tokens)
					</FieldLabel>
					<Input
						id="provider-options-google-thinkingBudget"
						type="number"
						inputMode="numeric"
						min={GOOGLE_THINKING_BUDGET_MIN}
						max={GOOGLE_THINKING_BUDGET_MAX}
						step={1}
						placeholder="provider-default"
						value={value.google.thinkingBudget === null ? '' : String(value.google.thinkingBudget)}
						aria-invalid={!!googleError}
						data-problem={!!googleError || undefined}
						disabled={disabled}
						onChange={(e) => updateGoogle({ thinkingBudget: numberValue(e.target.value) })}
					/>
					<FieldDescription>
						Thinking token budget for Google models, 0–32768. Use 0 to disable thinking, or leave
						blank for provider default.
					</FieldDescription>
					{googleError && <FieldError>{googleError}</FieldError>}
				</Field>
			)}
			{hiddenVendor && (
				<Field data-invalid>
					<FieldError>
						The saved {hiddenVendor} options are not valid. {modelId} does not use them.
					</FieldError>
					<Button
						type="button"
						variant="outline"
						disabled={disabled}
						data-problem
						onClick={() =>
							onChange({
								...value,
								[hiddenVendor]: ModelProviderOptions.parse({})[hiddenVendor],
							})
						}
					>
						Reset {hiddenVendor} options
					</Button>
				</Field>
			)}
		</div>
	)
}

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
	const outdated = settings.agent.versionNumber !== opened.agent.versionNumber
	if (outdated && !dirty) setOpened(settings)
	return (
		<VersionForm
			{...props}
			key={opened.agent.versionNumber}
			settings={outdated ? opened : settings}
			newerVersion={outdated ? settings.agent.versionNumber : null}
			onDirtyChange={setDirty}
		/>
	)
}

function VersionForm({
	settings,
	userId,
	mode = 'full',
	newerVersion,
	onDirtyChange,
}: AgentSettingsFormProps & {
	/** The agent's current version, when it moved on from the one these edits started from. */
	newerVersion: number | null
	onDirtyChange: (dirty: boolean) => void
}) {
	const { agent, definition, options, canEdit } = settings
	const { session } = useRouteContext({ from: '/_app' })
	const orgId = session.session.activeOrganizationId ?? ''
	const providerKeys = useQuery(orgProviderKeysQuery(orgId))
	const activeByokProviders = new Set(
		(providerKeys.data ?? []).filter((k) => k.status === 'active').map((k) => k.provider),
	)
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
	const [tab, setTab] = useState<SettingsTabId>('general')
	const [openGroups, setOpenGroups] = useState<ReadonlySet<AdvancedGroupId>>(new Set())
	const form = useAppForm({
		defaultValues: definition,
		validators: { onChange: validateAgentDefinition },
		// Save stays enabled so pressing it can show where the problem is.
		canSubmitWhenInvalid: true,
		onSubmitInvalid: ({ formApi }) => {
			const target = locateProblems({
				problems: problemNames(formApi.state.fieldMeta),
				currentTab: tab,
			})
			revealAndFocusProblem({
				form: formRef.current,
				reveal: () => {
					setTab(target.tab)
					setOpenGroups((open) => new Set([...open, ...target.groups]))
				},
			})
		},
		onSubmit: async ({ value, formApi }) => {
			await save.mutateAsync(value)
			formApi.reset(value)
		},
	})
	const dirty = useStore(form.store, (s) => !s.isDefaultValue)
	useEffect(() => onDirtyChange(dirty), [dirty, onDirtyChange])
	// Some fields keep the raw text being typed; a discard has to drop that too.
	const [discards, setDiscards] = useState(0)
	const disabled = !canEdit || save.isPending
	const compact = mode === 'compact'
	const toolsId = useId()
	const keytermsId = useId()

	const advancedGroup = ({ group, children }: { group: AdvancedGroupId; children: ReactNode }) => (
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

	const agentSection = (
		<SettingsSection
			title="Agent"
			description="Who the agent is and how it should behave."
			disabled={disabled}
		>
			<form.AppField name="name">{(f) => <f.TextField label="Name" />}</form.AppField>
			{!compact && (
				<form.AppField name="description">
					{(f) => <f.TextField label="Description" multiline rows={2} />}
				</form.AppField>
			)}
			<form.AppField name="instructions">
				{(f) => (
					<f.TextField
						label="Standing instructions"
						hint="Followed in every turn. Changes apply from the next message."
						multiline
						rows={5}
						// A long prompt scrolls in its box, so the model below stays in view.
						className="max-h-56"
					/>
				)}
			</form.AppField>
		</SettingsSection>
	)

	const modelSection = (
		<SettingsSection
			title="Model"
			description="Prices are catalog rates, before any markup your organization is charged. Changes apply from the next turn."
			disabled={disabled}
			footer={
				!compact &&
				advancedGroup({
					group: 'model',
					children: (
						<>
							<form.Field name="model.fallbackId">
								{(field) => (
									<form.Subscribe selector={(s) => s.values.model}>
										{(model) => (
											<ModelPicker
												label="Fallback model"
												hint={`Answers when the chat model fails or times out, and writes compaction summaries. Reasoning effort sent: ${effortLabel(
													effectiveEffort(
														{
															model: {
																id: model.fallbackId,
																reasoningEffort: model.reasoningEffort,
															},
														},
														options.chat,
													),
												)}.${model.fallbackId === model.id ? ' Same as the chat model, so no fallback leg runs.' : ''}`}
												value={field.state.value}
												models={options.chat}
												activeByokProviders={activeByokProviders}
												onChange={(id) =>
													field.handleChange(id as AgentDefinition['model']['fallbackId'])
												}
											/>
										)}
									</form.Subscribe>
								)}
							</form.Field>
							<form.AppField name="model.requestTimeoutMs">
								{(f) => (
									<f.NumberField
										label="Request timeout (seconds)"
										hint="A model call that has not answered within this time is abandoned; the fallback model answers when the call failed before it produced output."
										scale={1000}
									/>
								)}
							</form.AppField>
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									sessionAffinity: s.values.model.sessionAffinity,
								})}
							>
								{(caching) => (
									<form.AppField name="model.sessionAffinity">
										{(f) => (
											<f.SwitchField
												label="Session affinity"
												hint={`Route a thread's turns to the same replica so its prompt prefix stays cached. Effective: ${promptCachingLabel(effectivePromptCaching(caching))}.`}
											/>
										)}
									</form.AppField>
								)}
							</form.Subscribe>
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									fallbackId: s.values.model.fallbackId,
									sampling: s.values.model.sampling,
									providerOptions: s.values.model.providerOptions,
								})}
							>
								{({ modelId, fallbackId, sampling, providerOptions }) => {
									const chatModel = options.chat.find((m) => m.id === modelId)
									const chatEff = effectiveSampling({
										modelId,
										contextWindow: chatModel?.contextWindow ?? null,
										sampling,
									}).effective
									const fallbackModel = options.chat.find((m) => m.id === fallbackId)
									const fallbackEff = effectiveSampling({
										modelId: fallbackId,
										contextWindow: fallbackModel?.contextWindow ?? null,
										sampling,
									}).effective
									return (
										<>
											<FieldSeparator />
											<div className="flex flex-col gap-3">
												<div>
													<FieldTitle>Sampling</FieldTitle>
													<FieldDescription>
														Leave blank for the provider's default. Applies to the chat and fallback
														models.
													</FieldDescription>
												</div>
												<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
													{(
														[
															{
																key: 'temperature',
																label: 'Temperature',
																min: 0,
																max: 2,
																step: 0.1,
															},
															{
																key: 'topP',
																label: 'Top P',
																min: 0,
																max: 1,
																step: 0.05,
															},
															{
																key: 'maxOutputTokens',
																label: 'Max output tokens',
																min: 64,
																max: 131_072,
																step: 64,
															},
															{
																key: 'presencePenalty',
																label: 'Presence penalty',
																min: -2,
																max: 2,
																step: 0.1,
															},
															{
																key: 'frequencyPenalty',
																label: 'Frequency penalty',
																min: -2,
																max: 2,
																step: 0.1,
															},
															{
																key: 'seed',
																label: 'Seed',
																min: 0,
																max: 2_147_483_647,
																step: 1,
															},
														] as const
													).map((item) => (
														<form.Field key={item.key} name={`model.sampling.${item.key}`}>
															{(field) => {
																const problem = field.state.meta.errors[0]
																return (
																	<Field data-invalid={!!problem}>
																		<FieldLabel htmlFor={`sampling-${item.key}`}>
																			{item.label}
																		</FieldLabel>
																		<Input
																			id={`sampling-${item.key}`}
																			type="number"
																			// The iPhone decimal keypad has no minus key.
																			inputMode={item.min < 0 ? undefined : 'decimal'}
																			min={item.min}
																			max={item.max}
																			step={item.step}
																			placeholder="provider-default"
																			value={
																				field.state.value === null ? '' : String(field.state.value)
																			}
																			aria-invalid={!!problem}
																			data-problem={!!problem || undefined}
																			onChange={(e) => {
																				const raw = e.target.value.trim()
																				if (raw === '') {
																					field.handleChange(null)
																					return
																				}
																				const n = Number(raw)
																				if (Number.isFinite(n)) field.handleChange(n)
																			}}
																		/>
																		{problem && <FieldError>{String(problem)}</FieldError>}
																	</Field>
																)
															}}
														</form.Field>
													))}
												</div>
												{chatEff.clamped.length > 0 && (
													<p className="text-amber-700 text-sm dark:text-amber-400">
														Clamped on the chat model ({modelId}): {chatEff.clamped.join(', ')}
													</p>
												)}
												{fallbackEff.clamped.length > 0 && (
													<p className="text-amber-700 text-sm dark:text-amber-400">
														Clamped on fallback ({fallbackId}): {fallbackEff.clamped.join(', ')}
													</p>
												)}
											</div>
											<form.Field name="model.sampling.stopSequences">
												{(field) => {
													const errors = field.state.meta.errors.map((e) =>
														typeof e === 'string' ? { message: e } : e,
													) as Array<{ message?: string }>
													return (
														<StopSequencesFieldView
															idPrefix="sampling-stopSequences"
															value={field.state.value}
															disabled={disabled}
															errors={errors}
															onChange={field.handleChange}
														/>
													)
												}}
											</form.Field>
											<FieldSeparator />
											<ProviderOptionsFieldView
												modelId={modelId}
												value={providerOptions}
												disabled={disabled}
												onChange={(next) => form.setFieldValue('model.providerOptions', next)}
											/>
										</>
									)
								}}
							</form.Subscribe>
						</>
					),
				})
			}
		>
			<form.Field name="model.id">
				{(field) => (
					<form.Subscribe selector={(s) => s.values.model.reasoningEffort}>
						{(chosen) => (
							<ModelPicker
								label="Chat model"
								value={field.state.value}
								models={options.chat}
								activeByokProviders={activeByokProviders}
								onChange={(id) => {
									field.handleChange(id as AgentDefinition['model']['id'])
									// An effort the new model doesn't take can't be saved; fall back to its own default.
									const takes = options.chat.find((m) => m.id === id)?.efforts ?? []
									if (chosen !== 'provider-default' && !takes.includes(chosen))
										form.setFieldValue('model.reasoningEffort', 'provider-default')
								}}
							/>
						)}
					</form.Subscribe>
				)}
			</form.Field>
			<form.Subscribe selector={(s) => s.values.model}>
				{(model) => (
					<EffortField
						model={model}
						models={options.chat}
						onChange={(e) => form.setFieldValue('model.reasoningEffort', e)}
					/>
				)}
			</form.Subscribe>
		</SettingsSection>
	)

	const spendingSection = (
		<SettingsSection
			title="Spending and timezone"
			description="What the agent may cost, and the clock it goes by."
			disabled={disabled}
			footer={advancedGroup({
				group: 'spending',
				children: (
					<>
						<form.AppField name="limits.capMode">
							{(f) => (
								<f.SelectField
									label="Cap mode"
									hint="Hard stops every turn at the daily cap. Soft events never blocks user turns and downgrades event/schedule turns to the fallback model until the event hard ceiling."
									options={[
										{ value: 'hard', label: 'Hard: stop every turn at the daily cap' },
										{
											value: 'soft_events',
											label: 'Soft events: spare user turns; downgrade events until ceiling',
										},
									]}
								/>
							)}
						</form.AppField>
						<form.Subscribe selector={(s) => s.values.limits}>
							{(limits) => {
								const effective = effectiveEventCeilingUsd(limits)
								const sourceNote =
									limits.eventHardCeilingUsd === null ? ' (default: 2× daily cap)' : ''
								const modeNote =
									limits.capMode === 'soft_events'
										? `Effective ceiling: $${effective.toFixed(2)}/day${sourceNote}.`
										: `Applies when cap mode is soft events. Currently $${effective.toFixed(2)}/day${sourceNote}.`
								return (
									<form.Field name="limits.eventHardCeilingUsd">
										{(field) => {
											const id = `event-hard-ceiling-${field.name}`
											const invalid = !field.state.meta.isValid
											const errors = field.state.meta.errors.map((e) =>
												typeof e === 'string' ? { message: e } : e,
											) as Array<{ message?: string }>
											return (
												<Field data-invalid={invalid}>
													<FieldLabel htmlFor={id}>Event hard ceiling (USD)</FieldLabel>
													<Input
														id={id}
														type="number"
														inputMode="decimal"
														min={0}
														max={10_000}
														step={0.5}
														placeholder={effective.toFixed(2)}
														value={field.state.value === null ? '' : field.state.value}
														aria-invalid={invalid}
														data-problem={invalid || undefined}
														onBlur={field.handleBlur}
														onWheel={(e) => e.currentTarget.blur()}
														onChange={(e) =>
															field.handleChange(
																e.target.value === '' ? null : Number(e.target.value),
															)
														}
													/>
													<FieldDescription>
														Hard daily ceiling for event/schedule turns in soft events mode.{' '}
														{modeNote}
													</FieldDescription>
													{invalid && <FieldError errors={errors} />}
												</Field>
											)
										}}
									</form.Field>
								)
							}}
						</form.Subscribe>
					</>
				),
			})}
		>
			<form.AppField name="limits.dailyCapUsd">
				{(f) => (
					<f.NumberField
						label="Daily spend cap (USD)"
						hint={`The most this agent may be charged in a day, as billed (markup included). A turn stops after the step that reaches it; 0 stops every turn. ${capResetText}`}
						step={0.5}
						inputMode="decimal"
					/>
				)}
			</form.AppField>
			<form.AppField name="timezone">
				{(f) => (
					<f.TextField
						label="Agent's timezone"
						hint="Used for reminders and what 'today' means to the agent. IANA name, e.g. America/New_York. Recurring cron schedules run in UTC."
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
					/>
				)}
			</form.AppField>
		</SettingsSection>
	)

	const advancedSection = (
		<SettingsSection
			title="Advanced"
			description="The defaults suit most agents."
			footer={
				<div className="flex flex-col gap-3">
					{advancedGroup({
						group: 'conversation',
						children: (
							<>
								<form.AppField name="loop.messageConcurrency">
									{(f) => (
										<f.SelectField
											label="Messages sent during a reply"
											options={[
												{ value: 'queue', label: 'Queue: answer each in turn' },
												{ value: 'latest', label: 'Latest: answer only the newest' },
												{ value: 'merge', label: 'Merge: answer them together' },
												{ value: 'debounce', label: 'Debounce: wait for a pause, then answer' },
											]}
										/>
									)}
								</form.AppField>
								<form.AppField name="loop.sendReasoning">
									{(f) => (
										<f.SwitchField
											label="Send reasoning"
											hint="Stream the model's thinking to the chat while it works."
										/>
									)}
								</form.AppField>
								<form.AppField name="loop.maxSteps">
									{(f) => <f.NumberField {...LOOP_FIELDS.maxSteps} />}
								</form.AppField>
								<form.AppField name="loop.stallTimeoutMs">
									{(f) => <f.NumberField {...LOOP_FIELDS.stallTimeoutMs} />}
								</form.AppField>
							</>
						),
					})}
					{advancedGroup({
						group: 'compaction',
						children: (
							<>
								<form.AppField name="session.compaction.enabled">
									{(f) => (
										<f.SwitchField
											label="Compaction"
											hint="Off keeps the whole history, so a long thread can overflow the model."
										/>
									)}
								</form.AppField>
								<form.AppField name="session.compactAfterTokens">
									{(f) => (
										<f.NumberField
											label="Compact after (tokens)"
											hint="Measured by Think's own token estimate for the thread."
										/>
									)}
								</form.AppField>
								<form.AppField name="session.keepRecentTokens">
									{(f) => (
										<f.NumberField
											label="Keep recent (tokens)"
											hint="Left verbatim after a compaction; fewer than the trigger."
										/>
									)}
								</form.AppField>
								<form.AppField name="session.overflowGuardTokens">
									{(f) => (
										<f.NumberField
											label="Overflow guard (tokens)"
											hint="Compact before a step whose reported input would pass this. 0 turns it off."
										/>
									)}
								</form.AppField>
								<form.AppField name={MEDIA_EVICTION_FIELD.name}>
									{(f) => (
										<f.SwitchField
											label={MEDIA_EVICTION_FIELD.label}
											hint={MEDIA_EVICTION_FIELD.hint}
										/>
									)}
								</form.AppField>
								<form.Subscribe selector={(s) => s.values.session}>
									{(session) => (
										<FieldDescription className="font-medium text-foreground/80">
											{compactionSummary(effectiveCompaction(session))}
										</FieldDescription>
									)}
								</form.Subscribe>
							</>
						),
					})}
					{advancedGroup({
						group: 'structuredOutput',
						children: (
							<form.Subscribe
								selector={(s) => ({
									modelId: s.values.model.id,
									fallbackId: s.values.model.fallbackId,
								})}
							>
								{({ modelId, fallbackId }) => (
									<form.Field name="responseSchema">
										{(f) => (
											<ResponseSchemaField
												key={discards}
												value={f.state.value}
												onChange={(next) => f.handleChange(next)}
												modelId={modelId}
												fallbackId={fallbackId}
												disabled={disabled}
											/>
										)}
									</form.Field>
								)}
							</form.Subscribe>
						),
					})}
					{advancedGroup({
						group: 'tracing',
						children: (
							<>
								<form.Subscribe selector={(s) => s.values.tracing}>
									{(tracing) => {
										const hareHosts = typeof window !== 'undefined' ? [window.location.host] : []
										const endpointProblem = tracing.endpoint
											? otlpEndpointProblem(tracing.endpoint, { hareHosts })
											: null
										const maskedEndpoint = tracing.endpoint
											? maskEndpointCredentials(tracing.endpoint)
											: null
										const effective = !tracing.enabled
											? 'Off (disabled for this agent)'
											: endpointProblem
												? `Off (endpoint rejected: ${endpointProblem})`
												: maskedEndpoint
													? `On (${tracing.content ? 'full content' : 'metadata only'}) → ${maskedEndpoint}`
													: 'Platform OTLP binding if configured, otherwise Off (no endpoint set)'
										return (
											<FieldDescription>
												Sends OpenTelemetry GenAI spans for turns and tool calls. Effective:{' '}
												{effective}.
											</FieldDescription>
										)
									}}
								</form.Subscribe>

								<form.AppField name="tracing.enabled">
									{(f) => (
										<f.SwitchField
											label="Enable OTLP tracing"
											hint="Active by default when an OTLP endpoint (or platform binding) is configured."
										/>
									)}
								</form.AppField>
								<form.Field
									name="tracing.endpoint"
									validators={{
										onChange: ({ value }) => {
											if (!value) return undefined
											const hareHosts = typeof window !== 'undefined' ? [window.location.host] : []
											return otlpEndpointProblem(value, { hareHosts }) ?? undefined
										},
									}}
								>
									{(field) => {
										const id = `tracing-endpoint-${field.name}`
										const invalid = !field.state.meta.isValid
										const errors = field.state.meta.errors.map((e) =>
											typeof e === 'string' ? { message: e } : e,
										) as Array<{ message?: string }>
										return (
											<Field data-invalid={invalid}>
												<FieldLabel htmlFor={id}>OTLP HTTP endpoint</FieldLabel>
												<Input
													id={id}
													type="url"
													placeholder="https://otel.example.com/v1/traces"
													value={field.state.value ?? ''}
													aria-invalid={invalid}
													data-problem={invalid || undefined}
													onBlur={field.handleBlur}
													onChange={(e) => {
														const v = e.target.value.trim()
														field.handleChange(v === '' ? null : v)
													}}
												/>
												<FieldDescription>
													Self-host / BYO OTLP/JSON traces endpoint (HTTPS, public host). Leave
													blank to use the platform OTLP binding if configured, or keep tracing off.
												</FieldDescription>
												{invalid ? <FieldError errors={errors} /> : null}
											</Field>
										)
									}}
								</form.Field>
								<form.AppField name="tracing.content">
									{(f) => (
										<f.SwitchField
											label="Record message & tool payloads"
											hint="Off by default (metadata only: timings, usage, status, ids). Turn on only when debugging with a trusted collector."
										/>
									)}
								</form.AppField>
							</>
						),
					})}
				</div>
			}
		/>
	)

	const blocksSection = (
		<SettingsSection
			title="Context blocks"
			description={`Named notes the agent always sees. Up to ${MAX_CONTEXT_BLOCKS}.`}
			disabled={disabled}
		>
			<form.Field name="blocks" mode="array">
				{(field) => (
					<FieldGroup>
						{field.state.value.map((block, i) => (
							<Card key={i} size="sm">
								<CardHeader>
									<CardTitle>Block {i + 1}</CardTitle>
									<CardAction>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											disabled={disabled}
											aria-label={`Remove block ${block.label || i + 1}`}
											onClick={() => field.removeValue(i)}
										>
											<Trash2Icon />
										</Button>
									</CardAction>
								</CardHeader>
								<CardContent>
									<FieldGroup>
										<form.AppField name={`blocks[${i}].label`}>
											{(f) => <f.TextField label="Label" hint={CONTEXT_BLOCK_LABEL_HINT} />}
										</form.AppField>
										<form.AppField name={`blocks[${i}].description`}>
											{(f) => (
												<f.TextField
													label="Description"
													hint="Tells the model what this block holds (max 200 characters)."
												/>
											)}
										</form.AppField>
										<form.AppField name={`blocks[${i}].maxTokens`}>
											{(f) => (
												<f.NumberField
													label="Max tokens"
													step={100}
													hint="Per-block token cap (100–8,000; default 1,000)."
												/>
											)}
										</form.AppField>
										<form.AppField name={`blocks[${i}].writable`}>
											{(f) => (
												<f.SwitchField
													label="Writable"
													hint="On: the agent updates this block during the conversation. Off: read-only, always the initial content."
												/>
											)}
										</form.AppField>
										<form.AppField name={`blocks[${i}].initial`}>
											{(f) => (
												<f.TextField
													label="Initial content"
													hint="Starts as this text; read-only blocks always contain it."
													multiline
													rows={compact ? 3 : 4}
												/>
											)}
										</form.AppField>
									</FieldGroup>
								</CardContent>
							</Card>
						))}
						<Field orientation="horizontal">
							<Button
								type="button"
								variant="outline"
								disabled={disabled || field.state.value.length >= MAX_CONTEXT_BLOCKS}
								onClick={() => field.pushValue(nextContextBlock(field.state.value))}
							>
								<PlusIcon />
								Add block
							</Button>
						</Field>
					</FieldGroup>
				)}
			</form.Field>
		</SettingsSection>
	)

	const toolsSection = (
		<SettingsSection
			title="Tools"
			description="What the agent may use, and whether it asks first."
			disabled={disabled}
			footer={
				!compact &&
				advancedGroup({
					group: 'tools',
					children: (
						<form.AppField name="tools.maxResultChars">
							{(f) => (
								<f.NumberField
									label="Tool result cap (characters)"
									hint="Longer results are cut before the model reads them."
								/>
							)}
						</form.AppField>
					),
				})
			}
		>
			<form.AppField name="tools.toolSearch">
				{(f) => (
					<f.SwitchField
						label="Tool search"
						hint="Find and call tools by description instead of listing them all."
					/>
				)}
			</form.AppField>
			{TOOL_GROUPS.map(([name, label, hint]) => (
				<form.Subscribe
					key={name}
					selector={(s) => ({
						enabled: s.values.tools[name],
						mode: s.values.tools.approval[name],
					})}
				>
					{({ enabled, mode }) => {
						const value: ToolGroupSetting = enabled ? mode : 'off'
						const fieldId = `${toolsId}-${name}`
						return (
							<Field>
								<FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
								<Select
									value={value}
									onValueChange={(next) => {
										if (next === 'off') {
											form.setFieldValue(`tools.${name}`, false)
										} else {
											form.setFieldValue(`tools.${name}`, true)
											form.setFieldValue(`tools.approval.${name}`, next as 'always' | 'ask')
										}
									}}
								>
									<SelectTrigger id={fieldId} className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="off">Off</SelectItem>
										<SelectItem value="ask">Ask</SelectItem>
										<SelectItem value="always">Always</SelectItem>
									</SelectContent>
								</Select>
								<FieldDescription>
									{hint} {TOOL_GROUP_EFFECT[value]}.
								</FieldDescription>
							</Field>
						)
					}}
				</form.Subscribe>
			))}
			{/* Browser is the last tool group, so its engine sits right under it. */}
			<form.Subscribe selector={(s) => s.values.tools}>
				{(tools) => (
					<BrowserEngineField
						id={`${toolsId}-browserEngine`}
						tools={tools}
						disabled={disabled}
						onChange={(next) => form.setFieldValue('tools.browserEngine', next)}
					/>
				)}
			</form.Subscribe>
		</SettingsSection>
	)

	const voiceSection = (
		<SettingsSection
			title="Voice"
			description="Spoken calls with the agent. Voice must also be on for the organization."
			disabled={disabled}
			footer={
				!compact &&
				advancedGroup({
					group: 'voice',
					children: (
						<>
							<form.AppField name="voice.plainSpeech">
								{(f) => (
									<f.SwitchField
										label="Plain speech"
										hint="Strip markdown and emoji before speaking."
									/>
								)}
							</form.AppField>
							<form.AppField name="voice.minTranscriptChars">
								{(f) => (
									<f.NumberField
										label="Shortest transcript (characters)"
										hint="Shorter utterances are ignored as noise."
									/>
								)}
							</form.AppField>
						</>
					),
				})
			}
		>
			<form.AppField name="voice.enabled">
				{(f) => <f.SwitchField label="Voice calls" />}
			</form.AppField>
			<form.Field name="voice.tts.model">
				{(field) => (
					<VoiceModelField
						label="Text to speech"
						value={field.state.value}
						models={options.tts}
						onChange={(id) => {
							field.handleChange(id as AgentDefinition['voice']['tts']['model'])
							const speakers = options.tts.find((m) => m.id === id)?.speakers ?? []
							if (!speakers.includes(form.getFieldValue('voice.tts.speaker')))
								form.setFieldValue('voice.tts.speaker', speakers[0] ?? '')
						}}
					/>
				)}
			</form.Field>
			<form.Subscribe selector={(s) => s.values.voice.tts.model}>
				{(tts) => (
					<form.AppField name="voice.tts.speaker">
						{(f) => (
							<f.SelectField
								label="Speaker"
								options={(options.tts.find((m) => m.id === tts)?.speakers ?? []).map((s) => ({
									value: s,
									label: s.charAt(0).toUpperCase() + s.slice(1),
								}))}
							/>
						)}
					</form.AppField>
				)}
			</form.Subscribe>
			<form.Field name="voice.stt.model">
				{(field) => (
					<VoiceModelField
						label="Speech to text"
						value={field.state.value}
						models={options.stt}
						onChange={(id) => field.handleChange(id as AgentDefinition['voice']['stt']['model'])}
					/>
				)}
			</form.Field>
			{!compact && (
				<>
					<form.AppField name="voice.turnInstructions">
						{(f) => <f.TextField label="Voice instructions" multiline rows={4} />}
					</form.AppField>
					<Field>
						<FieldLabel>Key terms</FieldLabel>
						<FieldDescription>
							Names or jargon speech recognition should expect. Up to {MAX_KEYTERMS} terms,{' '}
							{MAX_KEYTERM_CHARS} characters each. Paste a comma- or newline-separated list to add
							several. Changes apply from the next call after saving.
						</FieldDescription>
						<form.Field name="voice.keyterms" mode="array">
							{(field) => (
								// `mode="array"` only re-renders when the list length changes, so subscribe to the
								// values themselves to keep each row's text and validation message in step.
								<form.Subscribe selector={(s) => s.values.voice.keyterms}>
									{(keyterms) => {
										const limitProblem = keytermsLimitProblem(keyterms.length)
										return (
											<div className="flex flex-col gap-2">
												{keyterms.map((term, i) => {
													const problem = keytermProblem(term)
													const label = `Key term ${i + 1}`
													const id = `${keytermsId}-${i}`
													return (
														<Field key={i} data-invalid={!!problem}>
															<FieldLabel htmlFor={id} className="sr-only">
																{label}
															</FieldLabel>
															<div className="flex items-center gap-2">
																<Input
																	id={id}
																	value={term}
																	placeholder="e.g. Bierman, Hare, Nova-3"
																	aria-invalid={!!problem}
																	data-problem={!!problem || undefined}
																	disabled={disabled}
																	onChange={(e) => field.replaceValue(i, e.target.value)}
																	onBlur={(e) => {
																		field.handleBlur()
																		const parsed = parseKeyterms(e.target.value)
																		if (parsed.length === 0) {
																			if (e.target.value !== '') field.replaceValue(i, '')
																			return
																		}
																		if (parsed.length === 1 && parsed[0] !== term) {
																			field.replaceValue(i, parsed[0] ?? '')
																			return
																		}
																		if (parsed.length > 1) {
																			field.setValue([
																				...keyterms.slice(0, i),
																				...parsed,
																				...keyterms.slice(i + 1),
																			])
																		}
																	}}
																/>
																<Button
																	type="button"
																	variant="ghost"
																	size="icon"
																	disabled={disabled}
																	aria-label={`Remove key term ${i + 1}`}
																	onClick={() => field.removeValue(i)}
																>
																	<Trash2Icon />
																</Button>
															</div>
															{problem && <FieldError>{problem}</FieldError>}
														</Field>
													)
												})}
												<Field orientation="horizontal">
													<Button
														type="button"
														variant="outline"
														disabled={disabled || keyterms.length >= MAX_KEYTERMS}
														onClick={() => field.pushValue('')}
													>
														<PlusIcon />
														Add key term
													</Button>
												</Field>
												{limitProblem && <FieldError>{limitProblem}</FieldError>}
											</div>
										)
									}}
								</form.Subscribe>
							)}
						</form.Field>
						<form.Subscribe selector={(s) => s.values.voice.keyterms}>
							{(keyterms) => (
								<FieldDescription className="font-medium text-foreground/80">
									{keytermsEffectiveLabel(keyterms)}
								</FieldDescription>
							)}
						</form.Subscribe>
					</Field>
				</>
			)}
		</SettingsSection>
	)

	const mcpSection = (
		<SettingsSection
			title="MCP servers"
			description="Tools from remote servers. Each member signs in for themselves where a server asks. Changes apply once saved."
			disabled={disabled}
			footer={advancedGroup({
				group: 'mcp',
				children: (
					<>
						<form.AppField name="mcp.connectTimeoutMs">
							{(f) => <f.NumberField {...MCP_CONNECT_TIMEOUT_FIELD} />}
						</form.AppField>
						<form.Subscribe selector={(s) => s.values.mcp.connectTimeoutMs}>
							{(ms) => (
								<FieldDescription className="font-medium text-foreground/80">
									{mcpConnectTimeoutEffective(ms)}
								</FieldDescription>
							)}
						</form.Subscribe>
					</>
				),
			})}
		>
			<form.Field name="mcp.servers" mode="array">
				{(field) => (
					<FieldGroup>
						{field.state.value.length > 0 && (
							<SectionErrorBoundary
								title="Could not load MCP server status"
								onReset={() =>
									void queryClient.invalidateQueries({ queryKey: ['connect-token', agent.id] })
								}
							>
								<ClientOnly fallback={<Skeleton className="h-16 w-full" />}>
									<Suspense fallback={<Skeleton className="h-16 w-full" />}>
										<HareAgentProvider agentId={agent.id} userId={userId}>
											<form.Subscribe
												selector={(s) =>
													s.values.mcp.servers.map((_, i) =>
														problemMessage({ fieldMeta: s.fieldMeta, name: `mcp.servers[${i}]` }),
													)
												}
											>
												{(problems) => (
													<McpServerList
														problems={problems}
														orgId={orgId}
														agentId={agent.id}
														canEdit={canEdit}
														servers={field.state.value}
														saved={definition.mcp.servers}
														disabled={disabled}
														onApprovalChange={(i, approval) =>
															form.setFieldValue(mcpServerFieldPath(i, 'approval'), approval)
														}
														onElicitationChange={(i, elicitation) =>
															form.setFieldValue(mcpServerFieldPath(i, 'elicitation'), elicitation)
														}
														onTransportChange={(i, transport) =>
															form.setFieldValue(mcpServerFieldPath(i, 'transport'), transport)
														}
														onRemove={(i) => field.removeValue(i)}
													/>
												)}
											</form.Subscribe>
										</HareAgentProvider>
									</Suspense>
								</ClientOnly>
							</SectionErrorBoundary>
						)}
						{field.state.value.length < MAX_MCP_SERVERS && (
							<AddMcpServer
								taken={field.state.value.map((s) => s.name)}
								disabled={disabled}
								onAdd={(server) => field.pushValue(server)}
							/>
						)}
					</FieldGroup>
				)}
			</form.Field>
		</SettingsSection>
	)

	const subAgentsSection = (
		<form.Subscribe
			selector={(s) => ({
				subAgents: s.values.subAgents,
				problem: problemMessage({ fieldMeta: s.fieldMeta, name: 'subAgents.agents' }),
			})}
		>
			{({ subAgents, problem }) => (
				<SubAgentsSection
					key={discards}
					currentAgentId={agent.id}
					disabled={disabled}
					value={subAgents}
					problem={problem}
					onChange={(next) => form.setFieldValue('subAgents', next)}
					footer={advancedGroup({
						group: 'subAgents',
						children: (
							<>
								<form.AppField name="subAgents.maxBudgetMs">
									{(f) => (
										<f.NumberField
											label="Background time limit (minutes)"
											hint="A background run is stopped after this long, 1–1,440."
											scale={60_000}
											min={60_000}
											max={86_400_000}
											step={60_000}
										/>
									)}
								</form.AppField>
								<form.AppField name="subAgents.noProgressBudgetMs">
									{(f) => (
										<f.NumberField
											label="Background no-progress limit (minutes)"
											hint="A background run that reports nothing for this long is stopped, 1–1,440. 0 turns it off."
											scale={60_000}
											min={0}
											max={86_400_000}
											step={60_000}
										/>
									)}
								</form.AppField>
								<form.AppField name="subAgents.maxConcurrent">
									{(f) => (
										<f.NumberField
											label="Max concurrent sub-agent runs"
											hint="1–5 at a time."
											min={1}
											max={5}
											step={1}
										/>
									)}
								</form.AppField>
							</>
						),
					})}
				/>
			)}
		</form.Subscribe>
	)

	const memorySection = (
		<SettingsSection
			title="Memory"
			description="Durable facts the agent keeps about each member across conversations."
			disabled={disabled}
			footer={advancedGroup({
				group: 'memory',
				children: (
					<form.AppField name="memory.maxTokens">
						{(f) => <f.NumberField label="Memory size (tokens)" />}
					</form.AppField>
				),
			})}
		>
			<form.AppField name="memory.enabled">{(f) => <f.SwitchField label="Memory" />}</form.AppField>
		</SettingsSection>
	)

	const schedulesSection = (
		<SettingsSection
			title="Scheduled tasks"
			description="Recurring prompts that run as metered turns in the agent's timezone. Only the organization owner can add, edit, or remove them."
			disabled={disabled}
			footer={
				<>
					<SchedulesSection
						agentId={agent.id}
						userId={userId}
						enabled={definition.schedules.enabled}
						canEdit={canEdit}
						maxPerAgent={definition.schedules.maxPerAgent}
						minIntervalMinutes={definition.schedules.minIntervalMinutes}
						defaultTimezone={definition.timezone}
						workflows={definition.workflows.map((workflow) => workflow.name)}
					/>
					{advancedGroup({
						group: 'schedules',
						children: (
							<>
								<form.AppField name="schedules.maxPerAgent">
									{(f) => (
										<f.NumberField
											label="Max schedules per agent"
											hint="Maximum number of scheduled tasks on this agent (1–50)."
										/>
									)}
								</form.AppField>
								<form.AppField name="schedules.minIntervalMinutes">
									{(f) => (
										<f.NumberField
											label="Minimum interval (minutes)"
											hint="Shortest gap allowed between scheduled runs (1–60)."
										/>
									)}
								</form.AppField>
							</>
						),
					})}
				</>
			}
		>
			<form.AppField name="schedules.enabled">
				{(f) => (
					<f.SwitchField label="Scheduled tasks" hint="Off keeps saved tasks but runs none." />
				)}
			</form.AppField>
		</SettingsSection>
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
					onValueChange={(next) => setTab(next as SettingsTabId)}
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
						{blocksSection}
					</TabsContent>
					<TabsContent value="voice">{voiceSection}</TabsContent>
					<TabsContent value="automations" className="flex flex-col gap-6">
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

type McpServer = AgentDefinition['mcp']['servers'][number]

const MAX_MCP_SERVERS = 10
const MCP_NAME = /^[a-z][a-z0-9-]{0,31}$/

/** MCP connect timeout bounds and units, matching `settings-layout.ts` and the definition schema. */
export const MCP_CONNECT_TIMEOUT_FIELD = {
	label: 'Connect timeout (seconds)',
	hint: 'How long a turn waits for configured MCP servers to finish connecting before starting. 0–15 seconds (0–15,000 ms), default 5 seconds; 0 means do not wait.',
	min: 0,
	max: 15_000,
	step: 1_000,
	scale: 1_000,
} as const

const MCP_TRANSPORT_LABELS: Record<McpTransportType, string> = {
	auto: 'Auto',
	sse: 'SSE',
	'streamable-http': 'Streamable HTTP',
}

/** Transport choices offered in the MCP settings UI, in schema order. */
export const MCP_TRANSPORT_OPTIONS: ReadonlyArray<{
	value: McpTransportType
	label: string
}> = MCP_TRANSPORT_TYPES.map((value) => ({ value, label: MCP_TRANSPORT_LABELS[value] }))

export const MCP_TRANSPORT_HINT =
	'Auto negotiates Streamable HTTP and falls back to SSE. SSE or Streamable HTTP forces that transport.'

/** Form path of a saved MCP server's field, matching the definition schema. */
export function mcpServerFieldPath(index: number, field: 'transport' | 'approval' | 'elicitation') {
	return `mcp.servers[${index}].${field}` as const
}

/** Builds the definition entry pushed by the Add server form. */
export function newMcpServer(input: {
	name: string
	url: string
	transport: McpTransportType
	approval?: McpApprovalMode
}): McpServer {
	return {
		name: input.name,
		url: input.url,
		transport: input.transport,
		approval: input.approval ?? 'auto',
		elicitation: 'off',
	}
}

/** Presentational transport picker, exported so its rendered markup can be tested without a form. */
export function McpTransportSelectView({
	id,
	value,
	disabled = false,
	ariaLabel,
	onChange,
}: {
	id?: string
	value: McpTransportType
	disabled?: boolean
	ariaLabel?: string
	onChange?: (next: McpTransportType) => void
}) {
	return (
		<select
			id={id}
			aria-label={ariaLabel}
			className="h-8 w-36 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
			value={value}
			disabled={disabled}
			onChange={(e) => onChange?.(e.target.value as McpTransportType)}
		>
			{MCP_TRANSPORT_OPTIONS.map((option) => (
				<option key={option.value} value={option.value}>
					{option.label}
				</option>
			))}
		</select>
	)
}

const MCP_ELICITATION_HINT: Record<McpElicitationMode, string> = {
	off: 'No prompts: the server cannot ask you anything in chat.',
	form: 'May ask you to fill in a form in chat.',
	url: 'May ask you in chat to open a web page.',
	all: 'May ask you in chat to fill in a form or open a web page.',
}

/** Which prompts a server may show in chat, exported so its markup can be tested without a form. */
export function McpElicitationSelectView({
	value,
	disabled = false,
	ariaLabel,
	onChange,
}: {
	value: McpElicitationMode
	disabled?: boolean
	ariaLabel: string
	onChange?: (next: McpElicitationMode) => void
}) {
	return (
		<select
			aria-label={ariaLabel}
			className="h-8 w-36 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
			value={value}
			disabled={disabled}
			onChange={(e) => onChange?.(e.target.value as McpElicitationMode)}
		>
			<option value="off">No prompts</option>
			<option value="form">Forms</option>
			<option value="url">Links</option>
			<option value="all">Both</option>
		</select>
	)
}

/** The form's servers, each with this member's connection to it once saved. */
function McpServerList({
	orgId,
	agentId,
	canEdit,
	servers,
	saved,
	problems,
	disabled,
	onApprovalChange,
	onElicitationChange,
	onTransportChange,
	onRemove,
}: {
	orgId: string
	agentId: string
	canEdit: boolean
	servers: McpServer[]
	saved: McpServer[]
	/** Each server's validation message, by position. */
	problems: ReadonlyArray<string | null>
	disabled: boolean
	onApprovalChange: (index: number, approval: McpApprovalMode) => void
	onElicitationChange: (index: number, elicitation: McpElicitationMode) => void
	onTransportChange: (index: number, transport: McpTransportType) => void
	onRemove: (index: number) => void
}) {
	const hare = useHareAgent()
	const statuses = useQuery(callQuery(hare, 'getMcpStatus'))
	return (
		<ItemGroup className="gap-2">
			{servers.map((server, i) => {
				const isSaved = saved.some(
					(s) => s.name === server.name && s.url === server.url && s.transport === server.transport,
				)
				const status = isSaved ? statuses.data?.find((s) => s.name === server.name) : undefined
				const approval = server.approval ?? 'auto'
				return (
					<div key={server.name} className="flex flex-col">
						<Item variant="outline" size="sm">
							<ItemContent className="min-w-0">
								<ItemTitle>{server.name}</ItemTitle>
								<ItemDescription className={status?.error ? 'line-clamp-none' : 'truncate'}>
									{status?.error ?? server.url}
								</ItemDescription>
								<ItemDescription className="text-xs">{mcpApprovalHint(approval)}</ItemDescription>
								<ItemDescription className="text-xs">
									{MCP_ELICITATION_HINT[server.elicitation ?? 'off']}
								</ItemDescription>
								{problems[i] && <FieldError>{problems[i]}</FieldError>}
							</ItemContent>
							<ItemActions className="w-full">
								<McpTransportSelectView
									value={server.transport ?? 'auto'}
									disabled={disabled}
									ariaLabel={`Transport for ${server.name}`}
									onChange={(transport) => onTransportChange(i, transport)}
								/>
								<Select
									disabled={disabled}
									value={approval}
									onValueChange={(value) => onApprovalChange(i, value as McpApprovalMode)}
								>
									<SelectTrigger className="w-28" aria-label={`Approval for ${server.name}`}>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="auto">Auto</SelectItem>
										<SelectItem value="always">Always</SelectItem>
										<SelectItem value="ask">Ask</SelectItem>
										<SelectItem value="never">Never</SelectItem>
									</SelectContent>
								</Select>
								<McpElicitationSelectView
									value={server.elicitation ?? 'off'}
									disabled={disabled}
									ariaLabel={`Prompts for ${server.name}`}
									onChange={(elicitation) => onElicitationChange(i, elicitation)}
								/>
								{!isSaved ? (
									<Badge variant="outline">Not saved</Badge>
								) : status ? (
									<McpConnection status={status} />
								) : statuses.isError ? (
									<Badge variant="destructive">Unavailable</Badge>
								) : (
									<Spinner />
								)}
								<Button
									type="button"
									variant="ghost"
									size="icon"
									disabled={disabled}
									aria-label={`Remove ${server.name}`}
									data-problem={!!problems[i] || undefined}
									onClick={() => onRemove(i)}
								>
									<Trash2Icon />
								</Button>
							</ItemActions>
						</Item>
						{isSaved ? (
							<McpHeaderSecretControl
								orgId={orgId}
								agentId={agentId}
								serverName={server.name}
								editable={canEdit}
								disabled={disabled}
							/>
						) : (
							<p className="mt-2 text-xs text-muted-foreground">
								Save this server to configure a static HTTP header secret.
							</p>
						)}
					</div>
				)
			})}
		</ItemGroup>
	)
}

/** Name and URL for a new server; the URL's host is checked again on save. */
export function AddMcpServer({
	taken,
	disabled,
	onAdd,
}: {
	taken: string[]
	disabled: boolean
	onAdd: (server: McpServer) => void
}) {
	const id = useId()
	const [name, setName] = useState('')
	const [url, setUrl] = useState('')
	const [transport, setTransport] = useState<McpTransportType>('auto')
	const nameProblem =
		name && !MCP_NAME.test(name)
			? 'Lowercase letters, digits and dashes, starting with a letter.'
			: taken.includes(name)
				? 'Another server has this name.'
				: null
	const urlProblem = url && !/^https:\/\/[^/\s]+/.test(url) ? 'Use an https URL.' : null
	const ready = name && url && !nameProblem && !urlProblem
	const add = () => {
		if (!ready) return
		onAdd(newMcpServer({ name, url, transport }))
		setName('')
		setUrl('')
		setTransport('auto')
	}
	return (
		<FieldGroup className="gap-3">
			<FieldTitle>Add a server</FieldTitle>
			<Field data-invalid={!!nameProblem}>
				<FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
				<Input
					id={`${id}-name`}
					value={name}
					placeholder="github"
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					aria-invalid={!!nameProblem}
					onChange={(e) => setName(e.target.value)}
				/>
				{nameProblem && <FieldError>{nameProblem}</FieldError>}
			</Field>
			<Field data-invalid={!!urlProblem}>
				<FieldLabel htmlFor={`${id}-url`}>URL</FieldLabel>
				<Input
					id={`${id}-url`}
					type="url"
					value={url}
					placeholder="https://mcp.example.com/mcp"
					aria-invalid={!!urlProblem}
					onChange={(e) => setUrl(e.target.value)}
					onKeyDown={(e) => {
						if (e.key !== 'Enter') return
						e.preventDefault()
						add()
					}}
				/>
				{urlProblem && <FieldError>{urlProblem}</FieldError>}
			</Field>
			<Field>
				<FieldLabel htmlFor={`${id}-transport`}>Transport</FieldLabel>
				<McpTransportSelectView
					id={`${id}-transport`}
					value={transport}
					disabled={disabled}
					onChange={setTransport}
				/>
				<FieldDescription>{MCP_TRANSPORT_HINT}</FieldDescription>
			</Field>
			<Field orientation="horizontal">
				<Button type="button" variant="outline" disabled={disabled || !ready} onClick={add}>
					<PlusIcon />
					Add server
				</Button>
			</Field>
		</FieldGroup>
	)
}

type ToolGroupSetting = 'off' | 'ask' | 'always'

const TOOL_GROUP_EFFECT: Record<ToolGroupSetting, string> = {
	off: 'Off: hidden from the model',
	ask: 'Ask: waits for approval before running',
	always: 'Always: runs without asking',
}

/** The switchable tool groups in display order. */
export const TOOL_GROUPS: ReadonlyArray<readonly [ToolApprovalGroup, string, string]> = [
	['webSearch', 'Web search', 'Search the web. Each search is charged.'],
	['webFetch', 'Web fetch', 'Read a web page.'],
	['reminders', 'Reminders', 'Schedule a message for later.'],
	['historySearch', 'History search', 'Search this thread, including compacted messages.'],
	['workspace', 'Workspace', 'Read and write files in a per-thread workspace.'],
	[
		'codeExecution',
		'Code execution',
		'Run code the model writes in a sandbox with no network. The code can call the other tools here and MCP tools, but not Workspace, Browser, or sub-agents; tools set to Ask still wait for approval.',
	],
	['browser', 'Browser', 'Drive a real browser: open pages, click, type, and read what loads.'],
]

/**
 * The reasoning effort the chat model is sent. A model whose catalog row lists efforts gets a picker showing
 * the level actually sent; one that lists none says the provider's default applies (L1).
 */
function EffortField({
	model,
	models,
	onChange,
}: {
	model: AgentDefinition['model']
	models: ChatModel[]
	onChange: (effort: AgentDefinition['model']['reasoningEffort']) => void
}) {
	const id = useId()
	const takes = models.find((m) => m.id === model.id)?.efforts ?? []
	if (takes.length === 0)
		return (
			<Field>
				<FieldLabel>Reasoning effort</FieldLabel>
				<FieldDescription>{PROVIDER_DEFAULT_TEXT}</FieldDescription>
			</Field>
		)
	return (
		<Field>
			<FieldLabel htmlFor={id}>Reasoning effort</FieldLabel>
			<Select
				value={effectiveEffort({ model }, models)}
				onValueChange={(e) => onChange(e as AgentDefinition['model']['reasoningEffort'])}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{takes.map((e) => (
						<SelectItem key={e} value={e}>
							{effortLabel(e)}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{model.reasoningEffort === 'provider-default' && (
				<FieldDescription>
					Hare sends the model's lowest level unless you pick another.
				</FieldDescription>
			)}
		</Field>
	)
}

const SUB_AGENT_MODES = [
	{ value: 'wait', label: 'Wait (in turn)' },
	{ value: 'background', label: 'Background (detached)' },
] as const

/** Per-entry controls for detached milestone progress reports. */
function SubAgentMilestonesFields({
	entry,
	name,
	disabled,
	onChange,
}: {
	entry: SubAgentEntry
	name: string
	disabled: boolean
	onChange: (next: SubAgentEntry) => void
}) {
	const namesId = useId()
	const modeId = useId()
	const hintId = useId()
	// Keep the raw text while typing so separators and trailing spaces are not swallowed by parsing.
	const [namesDraft, setNamesDraft] = useState(() => milestoneNamesText(entry))
	return (
		<div className="basis-full border-t pt-2.5">
			<div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_15rem]">
				<Field>
					<FieldLabel htmlFor={namesId}>Milestone names for {name}</FieldLabel>
					<Input
						id={namesId}
						value={namesDraft}
						placeholder="e.g. research, draft, done"
						disabled={disabled}
						aria-describedby={hintId}
						onChange={(e) => {
							setNamesDraft(e.target.value)
							onChange(setMilestoneNames(entry, e.target.value))
						}}
					/>
					<FieldDescription id={hintId}>
						Comma or newline separated, up to 20. Leave empty to turn milestones off; used by
						background runs.
					</FieldDescription>
				</Field>
				<Field>
					<FieldLabel htmlFor={modeId}>Milestone mode for {name}</FieldLabel>
					<Select
						value={milestoneMode(entry)}
						onValueChange={(mode) => onChange(setMilestoneMode(entry, mode as MilestoneMode))}
						disabled={disabled}
					>
						<SelectTrigger id={modeId} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{MILESTONE_MODE_OPTIONS.map((m) => (
								<SelectItem key={m.value} value={m.value}>
									{m.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<FieldDescription>
						Narrate as a status line or react as a new turn when a milestone is reported.
					</FieldDescription>
				</Field>
			</div>
		</div>
	)
}

/**
 * Sub-agents settings: pick other org agents to delegate to (up to 5) and choose Wait or Background mode.
 */
function SubAgentsSection({
	currentAgentId,
	disabled,
	value,
	problem,
	footer,
	onChange,
}: {
	currentAgentId: string
	disabled: boolean
	value: AgentDefinition['subAgents']
	/** Why the list of agents cannot be saved, e.g. too many milestone names. */
	problem: string | null
	footer: ReactNode
	onChange: (next: AgentDefinition['subAgents']) => void
}) {
	const { session } = useRouteContext({ from: '/_app' })
	const { data: orgAgents } = useQuery(agentsQuery(session.session.activeOrganizationId ?? ''))
	const [selectedId, setSelectedId] = useState('')
	const agentsList = (orgAgents?.agents ?? []).filter(
		(a) => a.id !== currentAgentId && a.status === 'active',
	)
	const nameById = new Map((orgAgents?.agents ?? []).map((a) => [a.id, a.name]))
	const entries = value.agents
	const taken = new Set(entries.map((e) => e.agentId))
	const available = agentsList.filter((a) => !taken.has(a.id))
	const add = () => {
		if (!selectedId || taken.has(selectedId) || entries.length >= 5) return
		onChange({ ...value, agents: [...entries, { agentId: selectedId, mode: 'wait' as const }] })
		setSelectedId('')
	}

	return (
		<SettingsSection
			title="Sub-agents"
			description="Other agents this one can hand tasks to. Each runs its own settings and is gated and billed under both agents."
			disabled={disabled}
			footer={footer}
		>
			<div className="flex flex-col gap-3">
				{entries.length > 0 && (
					<ItemGroup>
						{entries.map((entry, idx) => (
							<Item key={entry.agentId} variant="outline" size="sm">
								<ItemContent>
									<ItemTitle>{nameById.get(entry.agentId) ?? entry.agentId}</ItemTitle>
									<ItemDescription>
										{entry.mode === 'background'
											? 'Runs detached in the background and posts back when done.'
											: 'Returns its answer inside the current turn.'}
									</ItemDescription>
								</ItemContent>
								<ItemActions>
									<Select
										value={entry.mode}
										onValueChange={(mode) => {
											const next = [...entries]
											next[idx] = {
												...entry,
												mode: mode as 'wait' | 'background',
											}
											onChange({ ...value, agents: next })
										}}
										disabled={disabled}
									>
										<SelectTrigger
											className="w-full sm:w-44"
											aria-label={`Mode for ${nameById.get(entry.agentId) ?? entry.agentId}`}
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{SUB_AGENT_MODES.map((m) => (
												<SelectItem key={m.value} value={m.value}>
													{m.label}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										disabled={disabled}
										aria-label={`Remove ${nameById.get(entry.agentId) ?? entry.agentId}`}
										onClick={() =>
											onChange({
												...value,
												agents: entries.filter((e) => e.agentId !== entry.agentId),
											})
										}
									>
										<Trash2Icon />
									</Button>
								</ItemActions>
								<SubAgentMilestonesFields
									entry={entry}
									name={nameById.get(entry.agentId) ?? entry.agentId}
									disabled={disabled}
									onChange={(next) => {
										const nextEntries = [...entries]
										nextEntries[idx] = next
										onChange({ ...value, agents: nextEntries })
									}}
								/>
							</Item>
						))}
					</ItemGroup>
				)}
				{entries.length < 5 && (
					<Field orientation="horizontal" className="flex-wrap">
						<Select
							value={selectedId}
							onValueChange={setSelectedId}
							disabled={disabled || available.length === 0}
						>
							<SelectTrigger
								className="min-w-0 flex-1 sm:w-64 sm:flex-none"
								aria-label="Agent to add"
							>
								<SelectValue
									placeholder={
										available.length === 0 ? 'No other active agents' : 'Select an agent to add'
									}
								/>
							</SelectTrigger>
							<SelectContent>
								{available.map((a) => (
									<SelectItem key={a.id} value={a.id}>
										{a.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							type="button"
							variant="outline"
							disabled={disabled || !selectedId}
							onClick={add}
						>
							<PlusIcon />
							Add sub-agent
						</Button>
					</Field>
				)}
			</div>
			{problem && <FieldError>{problem}</FieldError>}
		</SettingsSection>
	)
}

/** A searchable chat model picker with each model's price and context window. */
export function ModelPicker({
	label,
	hint,
	value,
	models,
	activeByokProviders,
	onChange,
}: {
	label: string
	hint?: string
	value: string
	models: ChatModel[]
	activeByokProviders?: ReadonlySet<string>
	onChange: (id: string) => void
}) {
	const id = useId()
	const [open, setOpen] = useState(false)
	const [search, setSearch] = useState('')
	const selected = models.find((m) => m.id === value)
	const customCandidate = customModelCandidate(search, models)
	const isCustomByok = !selected && isByokCustomModel(value, activeByokProviders)
	// A model the catalog does not list can still run on the organization's own key for its provider.
	const keyProvider = selected || !isModelId(value) ? null : byokProviderOf(value)
	// A catalog model with a saved key for its provider runs on that key, not on credits.
	const catalogProvider = selected ? byokProviderOf(selected.id) : null
	const ownKeyProvider =
		catalogProvider && activeByokProviders?.has(catalogProvider) ? catalogProvider : null
	return (
		<Field data-invalid={!selected && !isCustomByok}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Popover
				open={open}
				onOpenChange={(next) => {
					setOpen(next)
					if (!next) setSearch('')
				}}
			>
				<PopoverTrigger asChild>
					<Button
						id={id}
						variant="outline"
						role="combobox"
						aria-expanded={open}
						className="w-full justify-between font-normal"
					>
						<span className="truncate">{selected?.label ?? value}</span>
						<ChevronsUpDownIcon className="shrink-0 opacity-50" />
					</Button>
				</PopoverTrigger>
				<PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
					<Command>
						<CommandInput
							placeholder="Search or enter model ID..."
							value={search}
							onValueChange={setSearch}
							className="text-base md:text-sm"
						/>
						<CommandList>
							<CommandEmpty>{customCandidate ? null : 'No offered model matches.'}</CommandEmpty>
							{customCandidate && (
								<CommandGroup>
									<CommandItem
										key={`custom:${customCandidate}`}
										value={customCandidate}
										keywords={[search]}
										onSelect={() => {
											setOpen(false)
											setSearch('')
											onChange(customCandidate)
										}}
									>
										<CheckIcon
											className={
												customCandidate === value ? 'shrink-0 opacity-100' : 'shrink-0 opacity-0'
											}
										/>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className="truncate">Use custom model: {customCandidate}</span>
											<span className="truncate text-muted-foreground text-xs">
												{isByokCustomModel(customCandidate, activeByokProviders)
													? 'Runs on your provider key (BYOK)'
													: `Needs a ${byokProviderOf(customCandidate) ?? 'provider'} key under Provider keys (BYOK)`}
											</span>
										</div>
									</CommandItem>
								</CommandGroup>
							)}
							<CommandGroup>
								{models.map((m) => (
									<CommandItem
										key={m.id}
										value={m.id}
										keywords={[m.label]}
										onSelect={() => {
											setOpen(false)
											onChange(m.id)
										}}
									>
										<CheckIcon
											className={m.id === value ? 'shrink-0 opacity-100' : 'shrink-0 opacity-0'}
										/>
										<div className="flex min-w-0 flex-1 flex-col">
											<span className="truncate">{m.label}</span>
											<span className="truncate text-muted-foreground text-xs">
												{chatDetails(m)}
											</span>
										</div>
									</CommandItem>
								))}
							</CommandGroup>
						</CommandList>
					</Command>
				</PopoverContent>
			</Popover>
			{selected ? (
				<FieldDescription>
					{chatDetails(selected)}
					{ownKeyProvider &&
						` Runs on your ${ownKeyProvider} key: your provider bills it, Hare does not.`}
				</FieldDescription>
			) : isCustomByok ? (
				<FieldDescription className="break-words">
					Custom model on your {keyProvider} key. Your provider bills its tokens; Hare does not.
				</FieldDescription>
			) : (
				<FieldError className="break-words">
					{keyProvider
						? `${value} is not offered, and there is no active ${keyProvider} key. Add one under Provider keys (BYOK) on the Usage page, or pick another model.`
						: `${value} is no longer offered. Pick another model.`}
				</FieldError>
			)}
			{selected?.deprecationDate && (
				<FieldDescription>
					{selected.label} is due to be retired on {selected.deprecationDate}.
				</FieldDescription>
			)}
			{hint && <FieldDescription>{hint}</FieldDescription>}
		</Field>
	)
}

/** A speech model picker with the chosen model's price, or whose key it runs on. */
export function VoiceModelField({
	label,
	value,
	models,
	onChange,
}: {
	label: string
	value: string
	models: VoiceModel[]
	onChange: (id: string) => void
}) {
	const id = useId()
	const selected = models.find((m) => m.id === value)
	return (
		<Field data-invalid={!selected}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Select value={value} onValueChange={onChange}>
				<SelectTrigger id={id} className="w-full">
					<SelectValue placeholder={value} />
				</SelectTrigger>
				<SelectContent>
					{models.map((m) => (
						<SelectItem key={m.id} value={m.id}>
							{m.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			{selected ? (
				<FieldDescription>{voicePrice(selected)}</FieldDescription>
			) : (
				<FieldError>
					{value} is not offered.{' '}
					{value === GEMINI_LIVE_STT_MODEL_ID && `${GEMINI_LIVE_STT_KEY_NEEDED}. `}
					Pick another model.
				</FieldError>
			)}
		</Field>
	)
}
