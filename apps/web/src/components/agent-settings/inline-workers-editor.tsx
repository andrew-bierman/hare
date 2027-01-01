// Editor for inline worker sub-agents defined directly inside an agent's settings.
import type { AgentSettings as Settings } from '@hare/core'
import { isModelId } from '@hare/definition'
import { PlusIcon, Trash2Icon, XIcon } from 'lucide-react'
import { useId, useMemo } from 'react'
import { ModelCombobox } from '@/components/model-combobox'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import type { OrgByok } from '@/lib/byok'
import { formatTokenPrice } from '@/lib/format'
import { modelLabel, useModelLabels } from '@/lib/model-labels'
import { modelSourceLabel } from '@/lib/model-source'
import {
	createDefaultInlineWorker,
	defaultWorkerInstructions,
	INLINE_WORKER_TOOL_OPTIONS,
	type InlineWorker,
	inlineWorkerNameProblem,
	MAX_INLINE_WORKERS,
	MAX_WORKER_TOOLS,
	splitWorkerTools,
	summarizeInlineWorkerEffective,
} from '@/lib/multi-agent-ux'

type ChatModel = Settings['options']['chat'][number]
type ByokModel = Settings['options']['byok']['chat'][number]

export interface InlineWorkersParentContext {
	orgId: string
	modelId: string
	maxConcurrent: number
	models: readonly ChatModel[]
	byokModels: readonly ByokModel[]
	byok: OrgByok
}

const SAME_AS_AGENT = 'same-as-agent'
const CUSTOM_MODEL = 'custom'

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

/** Inline worker cards under the sibling sub-agents list. */
export function InlineWorkersEditor({
	value,
	parent,
	disabled,
	problem,
	onChange,
}: {
	value: InlineWorker[]
	parent: InlineWorkersParentContext
	disabled: boolean
	problem: string | null
	onChange: (next: InlineWorker[]) => void
}) {
	const labels = useModelLabels(parent.orgId)
	const parentModelLabel = modelLabel(labels, parent.modelId)
	const comboboxModels = useMemo(
		() => parent.models.map((m) => ({ id: m.id, label: m.label, detail: chatDetails(m) })),
		[parent.models],
	)

	const updateWorker = (index: number, patch: Partial<InlineWorker>) => {
		onChange(value.map((worker, i) => (i === index ? { ...worker, ...patch } : worker)))
	}

	const removeWorker = (index: number) => {
		onChange(value.filter((_, i) => i !== index))
	}

	const addWorker = () => {
		if (disabled || value.length >= MAX_INLINE_WORKERS) return
		onChange([...value, createDefaultInlineWorker(value)])
	}

	return (
		<div className="flex flex-col gap-3 border-t pt-4">
			<div className="flex flex-col gap-1">
				<h3 className="text-sm font-medium text-foreground">Inline workers</h3>
				<p className="text-xs text-muted-foreground">
					Lightweight workers this agent can start in parallel, without a separate agent.
				</p>
			</div>

			{value.length > 0 && (
				<div className="flex flex-col gap-3">
					{value.map((worker, index) => (
						<InlineWorkerCard
							key={index}
							index={index}
							worker={worker}
							workers={value}
							parent={parent}
							parentModelLabel={parentModelLabel}
							comboboxModels={comboboxModels}
							modelLabelForId={(id) => modelLabel(labels, id)}
							disabled={disabled}
							onPatch={(patch) => updateWorker(index, patch)}
							onRemove={() => removeWorker(index)}
						/>
					))}
				</div>
			)}

			<div className="flex flex-wrap items-center gap-2">
				<Button
					type="button"
					variant="outline"
					disabled={disabled || value.length >= MAX_INLINE_WORKERS}
					onClick={addWorker}
				>
					<PlusIcon />
					Add worker
				</Button>
				{value.length >= MAX_INLINE_WORKERS && (
					<span className="text-xs text-muted-foreground">
						Maximum of {MAX_INLINE_WORKERS} inline workers reached.
					</span>
				)}
			</div>

			{problem && <FieldError>{problem}</FieldError>}
		</div>
	)
}

function InlineWorkerCard({
	index,
	worker,
	workers,
	parent,
	parentModelLabel,
	comboboxModels,
	modelLabelForId,
	disabled,
	onPatch,
	onRemove,
}: {
	index: number
	worker: InlineWorker
	workers: readonly InlineWorker[]
	parent: InlineWorkersParentContext
	parentModelLabel: string
	comboboxModels: readonly { id: string; label: string; detail: string }[]
	modelLabelForId: (id: string) => string
	disabled: boolean
	onPatch: (patch: Partial<InlineWorker>) => void
	onRemove: () => void
}) {
	const idBase = useId()
	const nameProblem = inlineWorkerNameProblem({ name: worker.name, index, workers })
	const { unknown } = splitWorkerTools(worker.toolsAllowlist)
	const selectedTools = new Set(worker.toolsAllowlist)
	const atToolLimit = worker.toolsAllowlist.length >= MAX_WORKER_TOOLS
	const modelMode = worker.modelId ? CUSTOM_MODEL : SAME_AS_AGENT
	const effectiveSummary = summarizeInlineWorkerEffective({
		worker,
		parentModelLabel,
		modelLabelForId,
	})

	const toggleTool = (toolId: string, checked: boolean) => {
		if (checked) {
			if (selectedTools.has(toolId) || worker.toolsAllowlist.length >= MAX_WORKER_TOOLS) return
			onPatch({ toolsAllowlist: [...worker.toolsAllowlist, toolId] })
		} else {
			onPatch({ toolsAllowlist: worker.toolsAllowlist.filter((t) => t !== toolId) })
		}
	}

	const removeTool = (toolId: string) => {
		onPatch({ toolsAllowlist: worker.toolsAllowlist.filter((t) => t !== toolId) })
	}

	return (
		<Item variant="outline" size="sm" className="flex-col flex-nowrap items-stretch gap-3">
			<div className="flex min-w-0 items-start justify-between gap-2">
				<ItemContent className="min-w-0">
					<ItemTitle className="flex min-w-0 flex-wrap items-center gap-2">
						<span className="min-w-0 font-mono text-sm wrap-anywhere">
							{worker.name || `worker-${index + 1}`}
						</span>
						<Badge variant="outline" className="text-[10px]">
							{worker.toolsAllowlist.length} {worker.toolsAllowlist.length === 1 ? 'tool' : 'tools'}
						</Badge>
					</ItemTitle>
					<ItemDescription className="min-w-0 text-xs wrap-anywhere">
						{effectiveSummary}
					</ItemDescription>
				</ItemContent>
				<ItemActions>
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						disabled={disabled}
						aria-label={`Remove worker ${worker.name || index + 1}`}
						onClick={onRemove}
					>
						<Trash2Icon className="size-4" />
					</Button>
				</ItemActions>
			</div>

			<div className="grid gap-3 border-t pt-3 sm:grid-cols-2">
				<Field data-invalid={nameProblem !== null}>
					<FieldLabel htmlFor={`${idBase}-name`}>Name</FieldLabel>
					<Input
						id={`${idBase}-name`}
						value={worker.name}
						disabled={disabled}
						maxLength={32}
						placeholder="worker"
						aria-invalid={nameProblem !== null}
						onChange={(e) => onPatch({ name: e.target.value })}
					/>
					{nameProblem ? (
						<FieldError>{nameProblem}</FieldError>
					) : (
						<FieldDescription>Lowercase slug, up to 32 characters.</FieldDescription>
					)}
				</Field>

				<Field>
					<FieldLabel htmlFor={`${idBase}-desc`}>Description</FieldLabel>
					<Input
						id={`${idBase}-desc`}
						value={worker.description}
						disabled={disabled}
						maxLength={200}
						placeholder="What this worker does"
						onChange={(e) => onPatch({ description: e.target.value })}
					/>
					<FieldDescription>Shown to the model when choosing a worker.</FieldDescription>
				</Field>
			</div>

			<Field>
				<FieldLabel htmlFor={`${idBase}-instructions`}>Instructions</FieldLabel>
				<Textarea
					id={`${idBase}-instructions`}
					value={worker.instructions ?? ''}
					disabled={disabled}
					rows={3}
					maxLength={16_000}
					placeholder={defaultWorkerInstructions(worker.name)}
					onChange={(e) =>
						onPatch({ instructions: e.target.value === '' ? undefined : e.target.value })
					}
				/>
				<FieldDescription>
					Optional. When empty, the runtime uses the default worker prompt shown above.
				</FieldDescription>
			</Field>

			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<Field className="min-w-0">
					<FieldLabel htmlFor={`${idBase}-model-mode`}>Model</FieldLabel>
					<Select
						value={modelMode}
						disabled={disabled}
						onValueChange={(next) => {
							if (next === SAME_AS_AGENT) {
								onPatch({ modelId: undefined })
							} else if (isModelId(parent.modelId)) {
								onPatch({ modelId: parent.modelId })
							}
						}}
					>
						<SelectTrigger id={`${idBase}-model-mode`} className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={SAME_AS_AGENT}>Same as this agent ({parentModelLabel})</SelectItem>
							<SelectItem value={CUSTOM_MODEL}>Specific model</SelectItem>
						</SelectContent>
					</Select>
					{worker.modelId && (
						<ModelCombobox
							id={`${idBase}-model-picker`}
							kind="chat"
							value={worker.modelId}
							models={comboboxModels}
							byokModels={parent.byokModels}
							byok={parent.byok}
							onChange={(nextId) => {
								if (isModelId(nextId)) onPatch({ modelId: nextId })
							}}
						/>
					)}
					<FieldDescription>
						{worker.modelId
							? `Uses ${modelLabelForId(worker.modelId)}.`
							: `Uses ${parentModelLabel}.`}
					</FieldDescription>
				</Field>

				<Field className="min-w-0">
					<FieldLabel htmlFor={`${idBase}-max-concurrent`}>Max concurrent runs</FieldLabel>
					<Input
						id={`${idBase}-max-concurrent`}
						type="number"
						inputMode="numeric"
						min={1}
						max={20}
						step={1}
						value={worker.maxConcurrent ?? ''}
						placeholder={`${parent.maxConcurrent} (agent limit)`}
						disabled={disabled}
						onChange={(e) => {
							if (e.target.value === '') {
								onPatch({ maxConcurrent: undefined })
								return
							}
							const next = Number(e.target.value)
							onPatch({ maxConcurrent: Number.isFinite(next) ? next : undefined })
						}}
					/>
					<FieldDescription>
						Optional, 1–20. Empty uses this agent's limit of {parent.maxConcurrent}.
					</FieldDescription>
				</Field>
			</div>

			<Field>
				<FieldLabel>
					Tools ({worker.toolsAllowlist.length} / {MAX_WORKER_TOOLS})
				</FieldLabel>
				<div className="grid gap-2 sm:grid-cols-2">
					{INLINE_WORKER_TOOL_OPTIONS.map((tool) => {
						const checked = selectedTools.has(tool.id)
						const boxDisabled = disabled || (!checked && atToolLimit)
						return (
							<label
								key={tool.id}
								className="flex cursor-pointer items-center gap-2 text-sm text-foreground"
							>
								<input
									type="checkbox"
									className="size-4 rounded border-input accent-primary disabled:cursor-not-allowed disabled:opacity-50"
									checked={checked}
									disabled={boxDisabled}
									onChange={(e) => toggleTool(tool.id, e.target.checked)}
								/>
								<span>{tool.label}</span>
							</label>
						)
					})}
				</div>
				{unknown.length > 0 && (
					<div className="flex flex-wrap items-center gap-1.5 pt-1">
						{unknown.map((name) => (
							<Badge key={name} variant="outline" className="gap-1 pr-1 font-mono text-xs">
								<span>{name}</span>
								<button
									type="button"
									disabled={disabled}
									aria-label={`Remove unknown tool ${name}`}
									className="rounded-sm p-0.5 hover:bg-muted disabled:opacity-50"
									onClick={() => removeTool(name)}
								>
									<XIcon className="size-3" />
								</button>
							</Badge>
						))}
					</div>
				)}
				<FieldDescription>
					Inline workers do not get apps (MCP servers), memory, or reminders. Each worker shares
					this agent's limit of {parent.maxConcurrent} sub-agent runs at once unless it sets its
					own.
				</FieldDescription>
			</Field>
		</Item>
	)
}
