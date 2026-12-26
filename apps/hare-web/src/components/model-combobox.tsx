// The searchable model picker the agent settings and the "New agent" dialog share (shadcn Combobox: Popover + Command).
import {
	byokBillingText,
	byokModelProblem,
	type ByokModelOption,
	byokProviderLabel,
	isModelId,
} from '@hare/definition'
import { useQueries } from '@tanstack/react-query'
import { CheckIcon, ChevronsUpDownIcon } from 'lucide-react'
import { useState } from 'react'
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

type ModelKind = 'chat' | 'tts' | 'stt'

interface ListedModel {
	id: string
	label: string
	detail: string
}

/** A gateway can list thousands of models; typing narrows them to these many. */
const MAX_LIVE_MODELS = 50

/** A model that runs on the organization's own provider key: whose key, or that it still needs one. */
const byokDetails = (m: ByokModelOption) =>
	m.hasKey ? byokBillingText(m.provider) : `Needs an active ${byokProviderLabel(m.provider)} key`

/** The suggested BYOK models the catalog does not already offer at a price. */
const unlisted = (byok: readonly ByokModelOption[], models: ReadonlyArray<{ id: string }>) =>
	byok.filter((m) => !models.some((listed) => listed.id === m.id))

/** What a model ID the organization can type looks like, on a gateway or key it has. */
export function modelIdExample(kind: ModelKind, byok: OrgByok): string {
	const [gateway] = byok.unifiedGateways
	if (gateway && kind === 'chat') return `${gateway}/anthropic/<model>`
	const provider = [...byok.activeProviders].find((name) => !byok.unifiedGateways.has(name))
	return `${provider ?? 'openai'}/<model>`
}

/** The live models that match what was typed, without those the picker already lists. */
export function matchingLiveModels(options: {
	models: ReadonlyArray<{ id: string; label: string }>
	listed: ReadonlyArray<{ id: string }>
	search: string
}): { shown: Array<{ id: string; label: string }>; more: number } {
	const listed = new Set(options.listed.map((m) => m.id))
	const text = options.search.trim().toLowerCase()
	const matches = options.models.filter(
		(m) =>
			!listed.has(m.id) &&
			(m.id.toLowerCase().includes(text) || m.label.toLowerCase().includes(text)),
	)
	return {
		shown: matches.slice(0, MAX_LIVE_MODELS),
		more: Math.max(0, matches.length - MAX_LIVE_MODELS),
	}
}

/** The open list. Mounted only while the picker is open, so providers are asked for their models only then. */
function ModelList({
	kind,
	value,
	models,
	byokModels,
	byok,
	onChoose,
}: {
	kind: ModelKind
	value: string
	models: readonly ListedModel[]
	byokModels: readonly ByokModelOption[]
	byok: OrgByok
	onChoose: (id: string) => void
}) {
	const [search, setSearch] = useState('')
	// Providers list their chat models; which of them speak or transcribe, the lists do not say.
	const providers = kind === 'chat' ? [...byok.activeProviders] : []
	const lists = useQueries({
		queries: providers.map((provider) => orgProviderModelsQuery(byok.orgId, provider)),
	})
	const own = unlisted(byokModels, models).map((m) => ({ ...m, detail: byokDetails(m) }))
	const listed = [...models, ...own]
	const live = matchingLiveModels({
		models: lists.flatMap((list) => list.data?.models ?? []),
		listed,
		search,
	})
	const withoutList = providers.filter(
		(_, i) => lists[i].isError || lists[i].data?.models.length === 0,
	)
	const everyModel = [...listed, ...live.shown]
	const typed = customModelCandidate(search, everyModel)
	const typedProblem = typed && byokModelProblem({ kind, modelId: typed, ...byok })
	const onGateways =
		kind === 'chat' ? gatewayModelCandidates(search, { ...byok, models: everyModel }) : []
	const item = (m: ListedModel) => (
		<CommandItem key={m.id} value={m.id} keywords={[m.label]} onSelect={() => onChoose(m.id)}>
			<CheckIcon className={m.id === value ? 'shrink-0 opacity-100' : 'shrink-0 opacity-0'} />
			<div className="flex min-w-0 flex-1 flex-col">
				<span className="truncate">{m.label}</span>
				<span className="truncate text-muted-foreground text-xs">{m.detail}</span>
			</div>
		</CommandItem>
	)
	const example = modelIdExample(kind, byok)
	return (
		<Command>
			<CommandInput
				placeholder="Search or type any model ID"
				value={search}
				onValueChange={setSearch}
				className="text-base md:text-sm"
			/>
			<CommandList>
				<CommandEmpty>
					{isModelId(search.trim())
						? 'No listed model matches.'
						: `No listed model matches. A model ID looks like ${example}.`}
				</CommandEmpty>
				{(typed || onGateways.length > 0) && (
					<CommandGroup heading="Use what you typed">
						{onGateways.map((id) =>
							item({ id, label: id, detail: 'Runs on your Cloudflare AI Gateway' }),
						)}
						{typed &&
							item({
								id: typed,
								label: `Use custom model: ${typed}`,
								detail: typedProblem ?? 'Runs on your provider key (BYOK)',
							})}
					</CommandGroup>
				)}
				<CommandGroup heading="Hare credits">{models.map(item)}</CommandGroup>
				{live.shown.length > 0 && (
					<CommandGroup heading="Listed by your providers">
						{live.shown.map((m) => item({ ...m, detail: m.id }))}
					</CommandGroup>
				)}
				<CommandGroup heading="Suggestions for provider keys">{own.map(item)}</CommandGroup>
			</CommandList>
			<div className="flex flex-col gap-1 border-t p-2 text-muted-foreground text-xs" role="status">
				<p>
					These are suggestions. You can type any model ID your keys can use, such as{' '}
					<code>{example}</code>.
				</p>
				{lists.some((list) => list.isLoading) && (
					<p className="flex items-center gap-1.5">
						<Spinner className="size-3" /> Loading models from your providers
					</p>
				)}
				{live.more > 0 && <p>{live.more} more from your providers. Type to narrow the list.</p>}
				{withoutList.length > 0 && (
					<p>Could not list models for {withoutList.join(', ')}. Type the model ID instead.</p>
				)}
				{byok.activeProviders.size === 0 && (
					<p>To use your own Cloudflare AI Gateway or provider, add it on the Usage page.</p>
				)}
			</div>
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
	const selected = [...models, ...byokModels].find((m) => m.id === value)
	return (
		<Popover modal={modal} open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					id={id}
					variant="outline"
					role="combobox"
					aria-expanded={open}
					className="w-full justify-between font-normal"
				>
					<span className="truncate">{selected?.label ?? (value || 'Select a model')}</span>
					<ChevronsUpDownIcon className="shrink-0 opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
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
