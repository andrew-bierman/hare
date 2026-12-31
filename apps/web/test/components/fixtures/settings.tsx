// Every component in components/agent-settings/, admin/ and usage/.
import { page } from 'vitest/browser'
import { BlocksSection, MemorySection } from '@/components/agent-settings/context-sections'
import {
	AdvancedSection,
	AgentSection,
	SpendingSection,
} from '@/components/agent-settings/general-sections'
import { InlineWorkersEditor } from '@/components/agent-settings/inline-workers-editor'
import {
	LiveVoiceAdvancedFields,
	LiveVoiceFields,
} from '@/components/agent-settings/live-voice-fields'
import {
	EffortField,
	ModelPicker,
	VoiceModelField,
} from '@/components/agent-settings/model-pickers'
import { ModelSection } from '@/components/agent-settings/model-section'
import { PersonaSection } from '@/components/agent-settings/persona-section'
import { AgentPersona } from '@/components/persona/agent-persona'
import { ResponseSchemaField } from '@/components/agent-settings/response-schema-field'
import {
	ProviderOptionsFieldView,
	StopSequencesFieldView,
} from '@/components/agent-settings/sampling-fields'
import { SchedulesSettings } from '@/components/agent-settings/schedules-settings'
import { SettingsAttention } from '@/components/agent-settings/settings-attention'
import { SubAgentDelegationSummary } from '@/components/agent-settings/sub-agent-cards'
import { SubAgentsSettings } from '@/components/agent-settings/sub-agents-section'
import { ToolsSection } from '@/components/agent-settings/tools-section'
import { VersionFormSaveBar } from '@/components/agent-settings/version-form-save-bar'
import { VoiceSection } from '@/components/agent-settings/voice-section'
import { ConditionFields } from '@/components/agent-settings/workflow-condition-fields'
import { MoreOptions, TextControl } from '@/components/agent-settings/workflow-controls'
import { StepCard } from '@/components/agent-settings/workflow-step-card'
import { WorkflowsSection } from '@/components/agent-settings/workflows-section'
import type { Fixture } from '../fixture'
import {
	ISO_DATE,
	LONG_CODE,
	LONG_ID,
	LONG_NAME,
	LONG_SENTENCE,
	LONG_TOOL,
	LONG_URL,
	LONG_WORD,
	many,
} from '../hostile'
import { adminFixtures } from '../settings-admin'
import {
	APP_API,
	BYOK,
	BYOK_MODEL,
	CHAT_ID,
	definitionOf,
	inAgent,
	inApp,
	inForm,
	OPTIONS,
	SERVERS,
	SLUG,
	STATUSES,
	STEP_ID,
	WORKFLOW_NAME,
} from '../settings-harness'
import { mcpFixtures } from '../settings-mcp'

const noop = () => {}
const AT = Date.parse(ISO_DATE)
const options = OPTIONS as { chat: never[]; tts: never[]; byok: { chat: never[]; live: never[] } }
const agent = { id: 'a', name: LONG_NAME, versionNumber: 3 } as never

const workflow = {
	name: WORKFLOW_NAME,
	description: LONG_SENTENCE.slice(0, 400),
	triggers: { webhook: true },
	steps: [
		{ type: 'agent', id: STEP_ID, prompt: LONG_CODE },
		{ type: 'approval', id: 'approve_the_reconciliation_now', needs: [STEP_ID], message: LONG_URL },
		{
			type: 'agent',
			id: 'publish_quarterly_report_to_all',
			needs: [STEP_ID, 'approve_the_reconciliation_now'],
			agentId: 'agent_2',
			prompt: `{{steps.${STEP_ID}.text}} ${LONG_WORD}`,
			when: { step: STEP_ID, path: 'items.0.identifier', op: 'contains', value: LONG_WORD },
		},
	],
}
const workflowDefinition = definitionOf({
	workflows: [
		workflow,
		...many(3, (i) => ({ ...workflow, name: `${WORKFLOW_NAME.slice(0, 46)}${i}`, triggers: {} })),
	],
})
const oneWorkflow = definitionOf({ workflows: [workflow] })

const workers = many(3, (i) => ({
	name: `${SLUG.slice(0, 30)}-${i}`,
	templateId: 'worker',
	description: LONG_WORD,
	instructions: LONG_SENTENCE,
	modelId: i === 0 ? BYOK_MODEL : undefined,
	toolsAllowlist: ['workspace', LONG_TOOL, `${LONG_TOOL}_second`],
	mode: 'wait' as const,
}))

const attentionDefinition = definitionOf({
	mcp: { servers: SERVERS },
	subAgents: { agents: [{ agentId: LONG_ID }, { agentId: 'agent_3' }] },
})

const scheduledTask = {
	id: 't',
	name: LONG_NAME,
	prompt: LONG_SENTENCE,
	workflow: null,
	schedule: '*/15 0-23 1-31 1-12 0-6',
	timezone: 'America/Argentina/ComodRivadavia',
	enabled: true,
	nextRunAt: AT,
	lastRunAt: AT,
	lastError: LONG_URL,
}

const workflowsFixture = (
	state: string,
	act?: Fixture['act'],
	ready?: Fixture['ready'],
): Fixture => ({
	file: 'agent-settings/workflows-section.tsx',
	state,
	render: () =>
		inApp(
			inForm(state === 'list' ? workflowDefinition : oneWorkflow, (form) => (
				<WorkflowsSection form={form} disabled={false} agentId="a" hasSavedWorkflows />
			)),
		),
	api: APP_API,
	ready: ready ?? WORKFLOW_NAME,
	act,
})

export const fixtures: Fixture[] = [
	...adminFixtures,
	...mcpFixtures,
	{
		file: 'agent-settings/context-sections.tsx',
		render: () =>
			inForm(
				definitionOf({
					blocks: many(4, (i) => ({
						label: `${STEP_ID.slice(0, 30)}_${i}`,
						description: LONG_WORD,
						initial: LONG_SENTENCE,
						writable: i % 2 === 0,
						maxTokens: 8000,
					})),
				}),
				(form, advancedGroup) => (
					<>
						<MemorySection
							form={form}
							disabled={false}
							advancedGroup={advancedGroup}
							chatModels={options.chat}
						/>
						<BlocksSection form={form} disabled={false} compact={false} />
					</>
				),
			),
		ready: STEP_ID.slice(0, 30),
	},
	{
		file: 'agent-settings/general-sections.tsx',
		render: () =>
			inForm(
				definitionOf({
					description: LONG_SENTENCE.slice(0, 480),
					tracing: { endpoint: LONG_URL, content: true },
					timezone: 'America/Argentina/ComodRivadavia',
					limits: { capMode: 'soft_events' },
				}),
				(form, advancedGroup) => (
					<>
						<AgentSection form={form} disabled={false} compact={false} />
						<SpendingSection
							form={form}
							disabled={false}
							advancedGroup={advancedGroup}
							capResetText="Resets at midnight America/Argentina/ComodRivadavia (in 23h 59m)."
						/>
						<AdvancedSection
							form={form}
							disabled={false}
							advancedGroup={advancedGroup}
							discards={0}
							chatModels={options.chat}
						/>
					</>
				),
			),
		ready: LONG_NAME,
	},
	{
		file: 'agent-settings/inline-workers-editor.tsx',
		render: () => (
			<InlineWorkersEditor
				value={workers as never}
				parent={{
					orgId: 'o',
					modelId: BYOK_MODEL,
					maxConcurrent: 20,
					models: options.chat,
					byokModels: options.byok.chat,
					byok: BYOK,
				}}
				disabled={false}
				problem="Another worker is already named that."
				onChange={noop}
			/>
		),
		api: APP_API,
		ready: LONG_TOOL,
	},
	{
		file: 'agent-settings/live-voice-fields.tsx',
		render: () =>
			inForm(
				definitionOf({
					voice: { mode: 'dual', live: { model: BYOK_MODEL, speaker: LONG_WORD.slice(0, 64) } },
				}),
				(form) => (
					<>
						<LiveVoiceFields
							form={form}
							voiceMode="dual"
							compact={false}
							options={OPTIONS}
							byok={BYOK}
							speakersOf={() => undefined}
						/>
						<LiveVoiceAdvancedFields form={form} />
					</>
				),
			),
		ready: BYOK_MODEL,
	},
	{
		file: 'agent-settings/model-pickers.tsx',
		render: () => (
			<div className="flex flex-col gap-4">
				<ModelPicker
					label="Chat model"
					hint="Answers chat turns. Changes apply from the next turn."
					value={CHAT_ID}
					models={options.chat}
					byokModels={options.byok.chat}
					byok={BYOK}
					onChange={noop}
				/>
				<ModelPicker
					label="Missing model"
					value={BYOK_MODEL}
					models={options.chat}
					byokModels={options.byok.chat}
					byok={BYOK}
					onChange={noop}
				/>
				<VoiceModelField
					label="Text to speech"
					kind="tts"
					value={BYOK_MODEL}
					models={options.tts}
					byokModels={options.byok.chat}
					byok={BYOK}
					onChange={noop}
				/>
				<EffortField
					model={definitionOf({ model: { id: BYOK_MODEL } }).model}
					models={options.chat}
					onChange={noop}
				/>
			</div>
		),
		ready: BYOK_MODEL,
	},
	{
		file: 'agent-settings/model-pickers.tsx',
		state: 'list open',
		render: () => (
			<ModelPicker
				label="Chat model"
				value={CHAT_ID}
				models={options.chat}
				byokModels={options.byok.chat}
				byok={BYOK}
				onChange={noop}
			/>
		),
		act: async () => {
			await page.getByRole('combobox').click()
		},
		ready: { selector: '[data-slot="popover-content"] [data-slot="command-item"]' },
	},
	{
		file: 'agent-settings/model-section.tsx',
		render: () =>
			inForm(
				definitionOf({
					model: {
						id: CHAT_ID,
						fallbackId: BYOK_MODEL,
						sampling: { temperature: 0.7, stopSequences: [LONG_WORD.slice(0, 60)] },
					},
				}),
				(form, advancedGroup) => (
					<ModelSection
						form={form}
						disabled={false}
						compact={false}
						options={OPTIONS}
						byok={BYOK}
						advancedGroup={advancedGroup}
					/>
				),
			),
		ready: BYOK_MODEL,
	},
	...(['edit', 'preview'] as const).map((mode): Fixture => ({
		file: 'agent-settings/response-schema-field.tsx',
		state: mode,
		render: () => (
			<ResponseSchemaField
				value={{
					type: 'object',
					properties: Object.fromEntries(
						many(20, (i) => [`${LONG_NAME}_${i}`, { type: 'string', description: LONG_URL }]),
					),
					required: [`${LONG_NAME}_0`],
					additionalProperties: false,
				}}
				onChange={noop}
				modelId={BYOK_MODEL}
				fallbackId={BYOK_MODEL}
				disabled={false}
			/>
		),
		act:
			mode === 'preview'
				? async () => {
						await page.getByRole('button', { name: 'Preview' }).click()
					}
				: undefined,
		ready: mode === 'preview' ? { selector: '[data-artifact-mode]' } : LONG_NAME,
	})),
	{
		file: 'agent-settings/sampling-fields.tsx',
		render: () => {
			const value = definitionOf().model.providerOptions
			return (
				<div className="flex flex-col gap-4">
					<StopSequencesFieldView
						idPrefix="stop"
						value={many(4, () => LONG_WORD)}
						onChange={noop}
					/>
					{['anthropic/claude', 'openai/gpt', 'google/gemini', BYOK_MODEL].map((modelId) => (
						<ProviderOptionsFieldView
							key={modelId}
							modelId={modelId}
							value={value}
							onChange={noop}
						/>
					))}
				</div>
			)
		},
		ready: BYOK_MODEL,
	},
	{
		file: 'agent-settings/schedules-settings.tsx',
		render: () =>
			inAgent(
				{ listScheduledTasks: [scheduledTask] },
				inForm(oneWorkflow, (form, advancedGroup) => (
					<SchedulesSettings
						form={form}
						disabled={false}
						agent={agent}
						definition={oneWorkflow}
						userId="u"
						canEdit
						advancedGroup={advancedGroup}
					/>
				)),
			),
		api: APP_API,
		ready: LONG_NAME,
	},
	{
		file: 'agent-settings/settings-attention.tsx',
		render: () =>
			inAgent(
				{ getMcpStatus: STATUSES },
				<SettingsAttention orgId="o" agentId="a" userId="u" definition={attentionDefinition} />,
			),
		api: APP_API,
		ready: 'Upstream refused the request',
	},
	{
		file: 'agent-settings/sub-agent-cards.tsx',
		render: () => (
			<SubAgentDelegationSummary
				summary={{
					total: 20,
					max: 20,
					pausedCount: 20,
					missingCount: 20,
					workerCount: 20,
					maxWorkers: 20,
				}}
				maxConcurrent={20}
				maxBudgetMs={86_340_000}
			/>
		),
		ready: '20 unavailable',
	},
	...[false, true].map((open): Fixture => ({
		file: 'agent-settings/sub-agents-section.tsx',
		state: open ? 'agent list open' : undefined,
		render: () =>
			inApp(
				inForm(
					definitionOf({
						subAgents: {
							agents: [{ agentId: 'agent_1' }, { agentId: LONG_ID }, { agentId: 'agent_3' }],
							workers: workers.slice(0, 1),
							ephemeral: { model: BYOK_MODEL },
						},
					}),
					(form, advancedGroup) => (
						<SubAgentsSettings
							form={form}
							disabled={false}
							agent={agent}
							discards={0}
							advancedGroup={advancedGroup}
						/>
					),
				),
			),
		api: APP_API,
		act: open
			? async () => {
					await page.getByRole('combobox', { name: 'Agent to add' }).click()
				}
			: undefined,
		ready: open ? { selector: '[data-slot="select-item"]' } : `1${LONG_NAME}`,
	})),
	{
		file: 'agent-settings/tools-section.tsx',
		render: () =>
			inForm(
				definitionOf({ tools: { browser: true, workspace: true, codeExecution: false } }),
				(form, advancedGroup) => (
					<ToolsSection
						form={form}
						disabled={false}
						compact={false}
						advancedGroup={advancedGroup}
					/>
				),
			),
		ready: 'Browser engine',
	},
	{
		file: 'agent-settings/version-form-save-bar.tsx',
		render: () =>
			inForm(definitionOf(), (form) => (
				<VersionFormSaveBar
					form={form}
					canEdit
					versionNumber={123_456_789}
					newerVersion={123_456_790}
					saveError={new Error(`Could not save: ${LONG_URL}`)}
					onDiscard={noop}
				/>
			)),
		ready: LONG_URL,
	},
	{
		file: 'agent-settings/voice-section.tsx',
		render: () =>
			inForm(
				definitionOf({
					voice: {
						keyterms: [LONG_WORD.slice(0, 50), LONG_ID.slice(0, 50)],
						tts: { model: '@cf/deepgram/aura-2-en', speaker: LONG_NAME.toLowerCase().slice(0, 64) },
						stt: { model: BYOK_MODEL },
						turnInstructions: LONG_SENTENCE,
					},
				}),
				(form, advancedGroup) => (
					<VoiceSection
						form={form}
						disabled={false}
						compact={false}
						options={OPTIONS}
						byok={BYOK}
						advancedGroup={advancedGroup}
					/>
				),
			),
		ready: BYOK_MODEL,
	},
	{
		file: 'persona/agent-persona.tsx',
		state: 'rose and green orbs',
		render: () => (
			<div className="flex items-center gap-4">
				<AgentPersona look={{ color: 'rose' }} state="idle" className="size-32" />
				<AgentPersona look={{ color: 'green' }} state="idle" className="size-32" />
			</div>
		),
		ready: { selector: '[data-slot="persona"]' },
	},
	{
		file: 'agent-settings/persona-section.tsx',
		render: () =>
			inForm(definitionOf(), (form) => (
				<PersonaSection form={form} disabled={false} agentId={LONG_ID} />
			)),
		act: async () => {
			await page
				.getByRole('button', { name: /Colour:/ })
				.first()
				.click()
		},
		ready: 'Graphite',
	},
	{
		file: 'agent-settings/workflow-condition-fields.tsx',
		render: () =>
			inForm(oneWorkflow, (form) => (
				<div className="flex flex-col gap-5">
					<ConditionFields
						form={form}
						disabled={false}
						name="workflows[0].steps[2]"
						step={oneWorkflow.workflows[0].steps[2]}
						before={oneWorkflow.workflows[0].steps.slice(0, 2)}
					/>
				</div>
			)),
		ready: LONG_WORD,
	},
	{
		file: 'agent-settings/workflow-controls.tsx',
		render: () => (
			<div className="flex flex-col gap-4">
				<TextControl
					label="Field in structured output (optional)"
					hint="Such as items.0.id. Leave it empty to compare the reply's text."
					value={LONG_ID}
					problem={`Only one workflow can start on the webhook; "${WORKFLOW_NAME}" already does`}
					onChange={noop}
				/>
				<MoreOptions label="Advanced" hasProblem>
					<TextControl
						label="Workflow name"
						value={LONG_URL}
						problem={`Duplicate workflow name "${WORKFLOW_NAME}"`}
						onChange={noop}
					/>
				</MoreOptions>
			</div>
		),
		ready: LONG_URL,
	},
	{
		file: 'agent-settings/workflow-step-card.tsx',
		render: () =>
			inApp(
				inForm(oneWorkflow, (form) => (
					<StepCard
						form={form}
						disabled={false}
						agentId="a"
						workflow={oneWorkflow.workflows[0]}
						workflowName="workflows[0]"
						step={oneWorkflow.workflows[0].steps[2]}
						index={2}
						onChange={noop}
						onMove={noop}
						onRemove={noop}
					/>
				)),
			),
		api: APP_API,
		act: async () => {
			await page.getByRole('button', { name: /^Advanced options for/ }).click()
		},
		ready: LONG_WORD,
	},
	workflowsFixture('list'),
	workflowsFixture(
		'steps and advanced open',
		async () => {
			await page.getByRole('button', { name: /^Advanced options for publish/ }).click()
		},
		LONG_WORD,
	),
	workflowsFixture(
		'add step menu open',
		async () => {
			await page.getByRole('button', { name: 'Add step' }).click()
		},
		{ selector: '[data-slot="dropdown-menu-item"]' },
	),
]
