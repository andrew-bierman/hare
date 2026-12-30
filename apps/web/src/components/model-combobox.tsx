// The searchable model picker the agent settings and the "New agent" dialog share (shadcn Combobox: Popover + Command).
import {
	byokBillingText,
	byokModelProblem,
	type ByokModelOption,
	byokProviderLabel,
	isModelId,
} from '@hare/definition'
import { useQueries } from '@tanstack/react-query'
import { CheckIcon, ChevronsUpDownIcon, CopyIcon } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import {
	customModelCandidate,
	gatewayModelCandidates,
	type OrgByok,
	orgProviderModelsQuery,
} from '@/lib/byok'
import {
	matchingLiveModels,
	modelIdExample,
	type ModelKind,
	modelProviderBadge,
	type ModelSourceFilter,
} from '@/lib/model-combobox'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

interface ListedModel {
	id: string
	label: string
	detail: string
}

/** A model that runs on the organization's own provider key: whose key, or that it still needs one. */
const byokDetails = (m: ByokModelOption) =>
	m.hasKey ? byokBillingText(m.provider) : `Needs an active ${byokProviderLabel(m.provider)} key`

/** The suggested BYOK models the catalog does not already offer at a price. */
const unlisted = (byok: readonly ByokModelOption[], models: ReadonlyArray<{ id: string }>) => {
	const listedIds = new Set(models.map((listed) => listed.id))
	return byok.filter((m) => !listedIds.has(m.id))
}

const ModelListStatusFooter = memo(function ModelListStatusFooter({
	kind,
	example,
	loadingProviders,
	moreCount,
	withoutList,
	hasActiveProviders,
}: {
	kind: ModelKind
	example: string
	loadingProviders: boolean
	moreCount: number
	withoutList: readonly string[]
	hasActiveProviders: boolean
}) {
	return (
		<div className="flex flex-col gap-1 border-t p-2 text-muted-foreground text-xs" role="status">
			<p>
				These are suggestions. You can type any model ID your keys or gateways can run, such as{' '}
				<code>{example}</code>. That is a custom model.
			</p>
			{kind !== 'chat' && (
				<p>
					Voice supports OpenAI, OpenAI-compatible, Google, or MiniMax (TTS) keys (Cloudflare AI
					Gateway requires a single-provider key rather than <code>/compat</code>).
				</p>
			)}
			{loadingProviders && (
				<p className="flex items-center gap-1.5">
					<Spinner className="size-3" /> Loading models from your providers
				</p>
			)}
			{moreCount > 0 && <p>{moreCount} more from your providers. Type to narrow the list.</p>}
			{withoutList.length > 0 && (
				<p>Could not list models for {withoutList.join(', ')}. Type the model ID instead.</p>
			)}
			{!hasActiveProviders && (
				<p>
					To use your own provider key or gateway, add one under Provider keys (BYOK) on the Usage
					page.
				</p>
			)}
		</div>
	)
})

const ModelListGroups = memo(function ModelListGroups({
	value,
	sourceFilter,
	models,
	own,
	liveShown,
	typed,
	typedProblem,
	onGateways,
	trimmedSearch,
	example,
	onChoose,
}: {
	value: string
	sourceFilter: ModelSourceFilter
	models: readonly ListedModel[]
	own: readonly ListedModel[]
	liveShown: readonly { id: string; label: string }[]
	typed: string | null
	typedProblem: string | null
	onGateways: readonly string[]
	trimmedSearch: string
	example: string
	onChoose: (id: string) => void
}) {
	const showCredits = sourceFilter !== 'byok'
	const showByok = sourceFilter !== 'credits'

	const item = (m: ListedModel) => {
		const provider = modelProviderBadge(m.id)
		return (
			<CommandItem key={m.id} value={m.id} keywords={[m.label]} onSelect={() => onChoose(m.id)}>
				<CheckIcon className={m.id === value ? 'shrink-0 opacity-100' : 'shrink-0 opacity-0'} />
				<div className="flex min-w-0 flex-1 flex-col">
					<div className="flex min-w-0 items-center gap-1.5">
						<span className="truncate" title={m.label}>
							{m.label}
						</span>
						{provider && (
							<Badge variant="outline" className="h-4 shrink-0 px-1 font-normal text-[10px]">
								{provider}
							</Badge>
						)}
					</div>
					<span className="truncate text-muted-foreground text-xs" title={m.detail}>
						{m.detail}
					</span>
				</div>
			</CommandItem>
		)
	}
	return (
		<CommandList>
			<CommandEmpty>
				{isModelId(trimmedSearch)
					? 'No listed model matches.'
					: `No listed model matches. Type <provider>/<model>, such as ${example}.`}
			</CommandEmpty>
			{(typed || onGateways.length > 0) && (
				<CommandGroup heading="Custom model (what you typed)">
					{onGateways.map((id) =>
						item({
							id,
							label: id,
							detail: 'Custom model, routed through your Cloudflare AI Gateway',
						}),
					)}
					{typed &&
						item({
							id: typed,
							label: `Use custom model: ${typed}`,
							detail: typedProblem ?? 'Custom model, runs on your provider key (BYOK)',
						})}
				</CommandGroup>
			)}
			{showCredits && <CommandGroup heading="Hare credits">{models.map(item)}</CommandGroup>}
			{showByok && liveShown.length > 0 && (
				<CommandGroup heading="Listed by your providers">
					{liveShown.map((m) => item({ ...m, detail: m.id }))}
				</CommandGroup>
			)}
			{showByok && (
				<CommandGroup heading="Suggested for your provider keys">{own.map(item)}</CommandGroup>
			)}
		</CommandList>
	)
})

/** The open list. Mounted only while the picker is open, so providers are asked for their models only then. */
export function ModelList({
	kind,
	value,
	models,
	byokModels,
	byok,
	onChoose,
	initialSearch = '',
}: {
	kind: ModelKind
	value: string
	models: readonly ListedModel[]
	byokModels: readonly ByokModelOption[]
	byok: OrgByok
	onChoose: (id: string) => void
	initialSearch?: string
}) {
	const [search, setSearch] = useState(initialSearch)
	const [sourceFilter, setSourceFilter] = useState<ModelSourceFilter>('all')
	const { copied, copy } = useCopyFeedback()
	// Providers list their chat models; which of them speak or transcribe, the lists do not say.
	const providers = useMemo(
		() => (kind === 'chat' ? [...byok.activeProviders] : []),
		[kind, byok.activeProviders],
	)
	const lists = useQueries({
		queries: providers.map((provider) => orgProviderModelsQuery(byok.orgId, provider)),
	})
	const own = useMemo(
		() => unlisted(byokModels, models).map((m) => ({ ...m, detail: byokDetails(m) })),
		[byokModels, models],
	)
	const listed = useMemo(() => [...models, ...own], [models, own])
	const liveModels = useMemo(() => lists.flatMap((list) => list.data?.models ?? []), [lists])
	const live = useMemo(
		() => matchingLiveModels({ models: liveModels, listed, search }),
		[liveModels, listed, search],
	)
	const withoutList = useMemo(
		() => providers.filter((_, i) => lists[i].isError || lists[i].data?.models.length === 0),
		[lists, providers],
	)
	const everyModel = useMemo(() => [...listed, ...live.shown], [listed, live.shown])
	const typed = customModelCandidate(search, everyModel)
	const typedProblem = typed ? byokModelProblem({ kind, modelId: typed, ...byok }) : null
	const onGateways =
		kind === 'chat' ? gatewayModelCandidates(search, { ...byok, models: everyModel }) : []
	const example = modelIdExample(kind, byok)
	const trimmedSearch = search.trim()
	const isExactListed = everyModel.some((m) => m.id === trimmedSearch)
	const showFormatHint =
		trimmedSearch.length > 0 && !isExactListed && !typed && onGateways.length === 0
	const byokCount = own.length + live.shown.length
	const showSourceFilter = models.length > 0 && byokCount > 0

	return (
		<Command>
			<CommandInput
				placeholder="Search models or type a custom provider/model ID..."
				value={search}
				onValueChange={setSearch}
				className="text-base md:text-sm"
			/>
			{showSourceFilter && (
				<div
					className="flex flex-wrap items-center gap-1 border-b bg-muted/20 px-2 py-1.5"
					role="group"
					aria-label="Filter model source"
					data-model-source-filter
				>
					{(
						[
							['all', `All (${models.length + byokCount})`],
							['credits', `Hare credits (${models.length})`],
							['byok', `Your keys (${byokCount})`],
						] as const
					).map(([filterKey, label]) => (
						<Button
							key={filterKey}
							type="button"
							size="xs"
							variant={sourceFilter === filterKey ? 'secondary' : 'ghost'}
							className="h-6 px-2 text-[11px] tabular-nums"
							aria-pressed={sourceFilter === filterKey}
							onClick={() => setSourceFilter(filterKey)}
						>
							{label}
						</Button>
					))}
				</div>
			)}
			<ModelListGroups
				value={value}
				sourceFilter={sourceFilter}
				models={models}
				own={own}
				liveShown={live.shown}
				typed={typed}
				typedProblem={typedProblem}
				onGateways={onGateways}
				trimmedSearch={trimmedSearch}
				example={example}
				onChoose={onChoose}
			/>
			{showFormatHint && (
				<p className="border-t bg-muted/40 px-3 py-2 text-muted-foreground text-xs">
					To use a custom model, type <code>&lt;provider&gt;/&lt;model&gt;</code>, such as{' '}
					<code>{example}</code>.
				</p>
			)}
			{typed && typedProblem && (
				<p className="border-t bg-destructive/5 px-3 py-2 text-destructive text-xs" role="alert">
					{typedProblem}
				</p>
			)}
			{value && (
				<div className="flex min-w-0 items-center justify-between gap-2 border-t bg-muted/20 px-2.5 py-1.5 text-[11px] text-muted-foreground">
					<span className="flex min-w-0 items-center gap-1.5">
						<span className="min-w-0 truncate font-mono" title={value}>
							Selected: {value}
						</span>
						{modelProviderBadge(value) && (
							<Badge variant="outline" className="h-4 shrink-0 px-1 font-normal text-[10px]">
								{modelProviderBadge(value)}
							</Badge>
						)}
					</span>
					<Button
						type="button"
						size="xs"
						variant="ghost"
						className="h-5 shrink-0 px-1.5 text-[11px]"
						aria-label={`Copy model ID ${value}`}
						onClick={() => void copy(value)}
					>
						{copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
						<span>{copied ? 'Copied' : 'Copy ID'}</span>
					</Button>
				</div>
			)}
			<ModelListStatusFooter
				kind={kind}
				example={example}
				loadingProviders={lists.some((list) => list.isLoading)}
				moreCount={live.more}
				withoutList={withoutList}
				hasActiveProviders={byok.activeProviders.size > 0}
			/>
		</Command>
	)
}

/** A searchable model picker: catalog models, the organization's own-key models, and any model ID typed in. */
export function ModelCombobox({
	id,
	kind,
	value,
	models,
	byokModels,
	byok,
	onChange,
	modal,
}: {
	id: string
	kind: ModelKind
	value: string
	models: readonly ListedModel[]
	byokModels: readonly ByokModelOption[]
	byok: OrgByok
	onChange: (id: string) => void
	/** Set inside a dialog, whose scroll lock would otherwise stop the list from scrolling. */
	modal?: boolean
}) {
	const [open, setOpen] = useState(false)
	const selected = useMemo(
		() => models.find((m) => m.id === value) ?? byokModels.find((m) => m.id === value),
		[models, byokModels, value],
	)
	const provider = useMemo(() => (value ? modelProviderBadge(value) : null), [value])
	const displayLabel = selected?.label ?? (value || 'Select a model')
	return (
		<Popover modal={modal} open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					id={id}
					variant="outline"
					role="combobox"
					aria-expanded={open}
					data-provider-badge={provider ?? undefined}
					title={provider && value ? `${displayLabel} (${provider})` : displayLabel}
					className="w-full min-w-0 justify-between gap-2 font-normal"
				>
					<span className="truncate">{displayLabel}</span>
					<ChevronsUpDownIcon className="shrink-0 opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				className="w-(--radix-popover-trigger-width) max-w-[calc(100vw-2rem)] min-w-0 p-0"
				align="start"
			>
				<ModelList
					kind={kind}
					value={value}
					models={models}
					byokModels={byokModels}
					byok={byok}
					onChoose={(next) => {
						setOpen(false)
						onChange(next)
					}}
				/>
			</PopoverContent>
		</Popover>
	)
}
