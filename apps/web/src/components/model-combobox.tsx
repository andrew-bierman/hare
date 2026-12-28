// The searchable model picker the agent settings and the "New agent" dialog share (shadcn Combobox: Popover + Command).
import {
	byokBillingText,
	byokModelProblem,
	type ByokModelOption,
	byokProviderLabel,
	isModelId,
} from '@hare/definition'
import { DEFAULT_LIVE_MODEL_ID, GEMINI_LIVE_STT_MODEL_ID, VENDOR_MODELS } from '@hare/kit/browser'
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

type ModelKind = 'chat' | 'tts' | 'stt' | 'live'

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

const UNSUPPORTED_TTS_PROVIDERS = new Set(['anthropic'])
const UNSUPPORTED_STT_OR_LIVE_PROVIDERS = new Set(['anthropic', 'minimax'])
const CHAT_GATEWAY_EXAMPLE =
	VENDOR_MODELS.chat.find((m) => m.id.startsWith('anthropic/'))?.id ?? 'anthropic/<model>'
const OPENAI_TTS_EXAMPLE =
	VENDOR_MODELS.tts.find((m) => m.id.startsWith('openai/'))?.id.slice('openai/'.length) ?? '<model>'
const GOOGLE_TTS_EXAMPLE =
	VENDOR_MODELS.tts.find((m) => m.id.startsWith('google/'))?.id ?? 'google/<model>'
const MINIMAX_TTS_EXAMPLE =
	VENDOR_MODELS.tts.find((m) => m.id.startsWith('minimax/'))?.id ?? 'minimax/<model>'
const OPENAI_LIVE_EXAMPLE =
	VENDOR_MODELS.live.find((m) => m.id.startsWith('openai/'))?.id ?? 'openai/<model>'
const OPENAI_STT_EXAMPLE =
	VENDOR_MODELS.stt
		.find((m) => m.id.startsWith('openai/') && m.id.includes('whisper'))
		?.id.slice('openai/'.length) ?? '<model>'

/** What a model ID the organization can type looks like, on a gateway or key it has. */
export function modelIdExample(kind: ModelKind, byok: OrgByok): string {
	const [gateway] = byok.unifiedGateways
	if (kind === 'chat') {
		if (gateway) return `${gateway}/${CHAT_GATEWAY_EXAMPLE}`
		const provider = [...byok.activeProviders].find((name) => !byok.unifiedGateways.has(name))
		return `${provider ?? 'openai'}/<model>`
	}
	const unsupported = kind === 'tts' ? UNSUPPORTED_TTS_PROVIDERS : UNSUPPORTED_STT_OR_LIVE_PROVIDERS
	const voiceProviders = [...byok.activeProviders].filter(
		(name) => !byok.unifiedGateways.has(name) && !unsupported.has(name),
	)
	const provider =
		voiceProviders.find((name) => name !== 'google' && name !== 'minimax') ?? voiceProviders[0]
	if (kind === 'tts') {
		if (provider === 'google') return GOOGLE_TTS_EXAMPLE
		if (provider === 'minimax') return MINIMAX_TTS_EXAMPLE
		return `${provider ?? 'openai'}/${OPENAI_TTS_EXAMPLE}`
	}
	if (kind === 'live') {
		return provider === 'openai' ? OPENAI_LIVE_EXAMPLE : DEFAULT_LIVE_MODEL_ID
	}
	return provider === 'google'
		? GEMINI_LIVE_STT_MODEL_ID
		: `${provider ?? 'openai'}/${OPENAI_STT_EXAMPLE}`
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

function ModelListStatusFooter({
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
}

function ModelListGroups({
	value,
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
	const item = (m: ListedModel) => (
		<CommandItem key={m.id} value={m.id} keywords={[m.label]} onSelect={() => onChoose(m.id)}>
			<CheckIcon className={m.id === value ? 'shrink-0 opacity-100' : 'shrink-0 opacity-0'} />
			<div className="flex min-w-0 flex-1 flex-col">
				<span className="truncate">{m.label}</span>
				<span className="truncate text-muted-foreground text-xs">{m.detail}</span>
			</div>
		</CommandItem>
	)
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
			<CommandGroup heading="Hare credits">{models.map(item)}</CommandGroup>
			{liveShown.length > 0 && (
				<CommandGroup heading="Listed by your providers">
					{liveShown.map((m) => item({ ...m, detail: m.id }))}
				</CommandGroup>
			)}
			<CommandGroup heading="Suggested for your provider keys">{own.map(item)}</CommandGroup>
		</CommandList>
	)
}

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
	const typedProblem = typed ? byokModelProblem({ kind, modelId: typed, ...byok }) : null
	const onGateways =
		kind === 'chat' ? gatewayModelCandidates(search, { ...byok, models: everyModel }) : []
	const example = modelIdExample(kind, byok)
	const trimmedSearch = search.trim()
	const isExactListed = everyModel.some((m) => m.id === trimmedSearch)
	const showFormatHint =
		trimmedSearch.length > 0 && !isExactListed && !typed && onGateways.length === 0
	return (
		<Command>
			<CommandInput
				placeholder="Search models or type a custom provider/model ID..."
				value={search}
				onValueChange={setSearch}
				className="text-base md:text-sm"
			/>
			<ModelListGroups
				value={value}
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
