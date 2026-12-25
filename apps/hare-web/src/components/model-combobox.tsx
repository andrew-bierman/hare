// The searchable model picker the agent settings and the "New agent" dialog share (shadcn Combobox: Popover + Command).
import {
	byokBillingText,
	byokModelProblem,
	type ByokModelOption,
	byokProviderLabel,
} from '@hare/definition'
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
import { customModelCandidate } from '@/lib/byok'

/** A model that runs on the organization's own provider key: whose key, or that it still needs one. */
const byokDetails = (m: ByokModelOption) =>
	m.hasKey ? byokBillingText(m.provider) : `Needs an active ${byokProviderLabel(m.provider)} key`

/** The suggested BYOK models the catalog does not already offer at a price. */
const unlisted = (byok: readonly ByokModelOption[], models: ReadonlyArray<{ id: string }>) =>
	byok.filter((m) => !models.some((listed) => listed.id === m.id))

/** A searchable model picker: catalog models, the organization's own-key models, and any model ID typed in. */
export function ModelCombobox({
	id,
	kind,
	value,
	models,
	byokModels,
	activeByokProviders,
	onChange,
	modal,
}: {
	id: string
	kind: 'chat' | 'tts' | 'stt'
	value: string
	models: ReadonlyArray<{ id: string; label: string; detail: string }>
	byokModels: readonly ByokModelOption[]
	activeByokProviders: ReadonlySet<string>
	onChange: (id: string) => void
	/** Set inside a dialog, whose scroll lock would otherwise stop the list from scrolling. */
	modal?: boolean
}) {
	const [open, setOpen] = useState(false)
	const [search, setSearch] = useState('')
	const own = unlisted(byokModels, models).map((m) => ({ ...m, detail: byokDetails(m) }))
	const selected = [...models, ...own].find((m) => m.id === value)
	const custom = customModelCandidate(search, [...models, ...own])
	const customProblem =
		custom && byokModelProblem({ kind, modelId: custom, activeProviders: activeByokProviders })
	const choose = (next: string) => {
		setOpen(false)
		setSearch('')
		onChange(next)
	}
	const item = (m: { id: string; label: string; detail: string }) => (
		<CommandItem key={m.id} value={m.id} keywords={[m.label]} onSelect={() => choose(m.id)}>
			<CheckIcon className={m.id === value ? 'shrink-0 opacity-100' : 'shrink-0 opacity-0'} />
			<div className="flex min-w-0 flex-1 flex-col">
				<span className="truncate">{m.label}</span>
				<span className="truncate text-muted-foreground text-xs">{m.detail}</span>
			</div>
		</CommandItem>
	)
	return (
		<Popover
			modal={modal}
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
					<span className="truncate">{selected?.label ?? (value || 'Select a model')}</span>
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
						<CommandEmpty>{custom ? null : 'No offered model matches.'}</CommandEmpty>
						{custom && (
							<CommandGroup>
								{item({
									id: custom,
									label: `Use custom model: ${custom}`,
									detail: customProblem ?? 'Runs on your provider key (BYOK)',
								})}
							</CommandGroup>
						)}
						<CommandGroup heading="Hare credits">{models.map(item)}</CommandGroup>
						<CommandGroup heading="Your provider keys">{own.map(item)}</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	)
}
