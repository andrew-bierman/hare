// Searchable IANA timezone picker built from shadcn Popover + Command.
import { CheckIcon, ChevronsUpDownIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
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

function supportedTimeZones(): string[] {
	try {
		// Chromium's list leaves UTC out, and Hare offers it as a choice like any other.
		return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC')]
	} catch {
		return ['UTC']
	}
}

const TIME_ZONES = supportedTimeZones()
const TIME_ZONE_INDEX = TIME_ZONES.map((tz) => ({ tz, lower: tz.toLowerCase() }))
const MAX_VISIBLE_ZONES = 60

export function TimeZoneCombobox({
	id,
	value,
	onChange,
	disabled,
}: {
	id?: string
	value: string
	onChange: (timeZone: string) => void
	disabled?: boolean
}) {
	const [open, setOpen] = useState(false)
	const [search, setSearch] = useState('')

	const { visible, totalMatched } = useMemo(() => {
		const q = search.trim().toLowerCase()
		if (!q) {
			const head = TIME_ZONES.slice(0, MAX_VISIBLE_ZONES)
			const list =
				value && TIME_ZONES.includes(value) && !head.includes(value)
					? [value, ...head.slice(0, MAX_VISIBLE_ZONES - 1)]
					: head
			return { visible: list, totalMatched: TIME_ZONES.length }
		}
		const exactOrPrefix: string[] = []
		const other: string[] = []
		for (const entry of TIME_ZONE_INDEX) {
			if (!entry.lower.includes(q)) continue
			if (entry.lower.startsWith(q)) {
				exactOrPrefix.push(entry.tz)
			} else {
				other.push(entry.tz)
			}
		}
		const matched = [...exactOrPrefix, ...other]
		return {
			visible: matched.slice(0, MAX_VISIBLE_ZONES),
			totalMatched: matched.length,
		}
	}, [search, value])

	const hiddenCount = Math.max(0, totalMatched - visible.length)

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next)
				if (!next) setSearch('')
			}}
			modal
		>
			<PopoverTrigger asChild>
				<Button
					id={id}
					type="button"
					variant="outline"
					role="combobox"
					aria-expanded={open}
					disabled={disabled}
					className="w-full justify-between font-normal"
				>
					<span className="truncate" title={value || undefined}>
						{value || 'Select a timezone'}
					</span>
					<ChevronsUpDownIcon className="opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
				{open ? (
					<Command shouldFilter={false}>
						<CommandInput
							placeholder="Search timezones..."
							value={search}
							onValueChange={setSearch}
							className="text-base md:text-sm"
						/>
						<CommandList>
							<CommandEmpty>No timezone found.</CommandEmpty>
							<CommandGroup>
								{visible.map((tz) => (
									<CommandItem
										key={tz}
										value={tz}
										onSelect={() => {
											onChange(tz)
											setOpen(false)
											setSearch('')
										}}
									>
										<span className="truncate" title={tz}>
											{tz}
										</span>
										<CheckIcon className={tz === value ? 'ml-auto' : 'ml-auto opacity-0'} />
									</CommandItem>
								))}
							</CommandGroup>
						</CommandList>
						{hiddenCount > 0 && (
							<p className="border-t px-2.5 py-1.5 text-muted-foreground text-xs">
								{hiddenCount} more timezones — type to narrow the list.
							</p>
						)}
					</Command>
				) : null}
			</PopoverContent>
		</Popover>
	)
}
