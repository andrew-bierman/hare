// Searchable IANA timezone picker built from shadcn Popover + Command, with UTC offsets,
// live local clock previews, curated common zones, and one-click local timezone detection.
import { CheckIcon, ChevronsUpDownIcon, LocateFixedIcon } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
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
import {
	buildTimeZoneEntries,
	COMMON_TIMEZONES,
	detectBrowserTimeZone,
	filterTimeZoneEntries,
	formatTimeZoneLocalClock,
	formatTimeZoneOffset,
	type TimeZoneEntry,
} from '@/lib/timezone-ux'

function supportedTimeZones(): string[] {
	try {
		// Chromium's list leaves UTC out, and Hare offers it as a choice like any other.
		return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC')]
	} catch {
		return ['UTC']
	}
}

const TIME_ZONES = supportedTimeZones()
const TIME_ZONE_SET = new Set(TIME_ZONES)
const MAX_VISIBLE_ZONES = 60

export const TimeZoneCombobox = memo(function TimeZoneCombobox({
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
	const [openedAt, setOpenedAt] = useState<Date>(() => new Date())

	const entries = useMemo(() => buildTimeZoneEntries(TIME_ZONES, openedAt), [openedAt])
	const entryByZone = useMemo(() => new Map(entries.map((entry) => [entry.tz, entry])), [entries])
	const commonEntries = useMemo(
		() =>
			COMMON_TIMEZONES.map((tz) => entryByZone.get(tz)).filter(
				(entry): entry is TimeZoneEntry => entry !== undefined,
			),
		[entryByZone],
	)
	const browserTz = useMemo(() => (open ? detectBrowserTimeZone(TIME_ZONE_SET) : null), [open])
	const selectedOffset = useMemo(
		() => (value ? formatTimeZoneOffset(value, openedAt) : ''),
		[value, openedAt],
	)
	const selectedClock = useMemo(
		() => (open && value ? formatTimeZoneLocalClock(value, openedAt) : ''),
		[open, value, openedAt],
	)

	const trimmedSearch = search.trim()
	const { visible, totalMatched } = useMemo(
		() =>
			filterTimeZoneEntries(entries, {
				query: search,
				currentValue: value,
				maxVisible: MAX_VISIBLE_ZONES,
			}),
		[entries, search, value],
	)

	const hiddenCount = Math.max(0, totalMatched - visible.length)
	const choose = (tz: string) => {
		onChange(tz)
		setOpen(false)
		setSearch('')
	}

	const renderZoneItem = (entry: TimeZoneEntry) => {
		const clock = formatTimeZoneLocalClock(entry.tz, openedAt)
		return (
			<CommandItem
				key={entry.tz}
				value={entry.tz}
				aria-label={entry.tz}
				onSelect={() => choose(entry.tz)}
			>
				<span className="truncate">{entry.tz}</span>
				<span
					aria-hidden="true"
					className="ml-auto flex shrink-0 items-center gap-2 text-muted-foreground text-xs tabular-nums"
				>
					{entry.offset && <span>{entry.offset}</span>}
					{clock && <span>{clock}</span>}
					<CheckIcon
						className={entry.tz === value ? 'size-4 text-foreground' : 'size-4 opacity-0'}
					/>
				</span>
			</CommandItem>
		)
	}

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next)
				if (next) setOpenedAt(new Date())
				else setSearch('')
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
					title={selectedOffset ? `${value} (${selectedOffset})` : value || undefined}
					data-offset={selectedOffset || undefined}
					className="w-full justify-between font-normal"
				>
					<span className="truncate">{value || 'Select a timezone'}</span>
					<ChevronsUpDownIcon className="shrink-0 opacity-50" />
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
						{value && (selectedOffset || selectedClock) && (
							<div className="flex items-center justify-between gap-2 border-b bg-muted/30 px-2.5 py-1.5 text-muted-foreground text-xs">
								<span className="truncate">Current: {value}</span>
								<span className="shrink-0 tabular-nums">
									{[selectedOffset, selectedClock].filter(Boolean).join(' · ')}
								</span>
							</div>
						)}
						{browserTz && browserTz !== value && (
							<div className="border-b p-1.5">
								<Button
									type="button"
									size="xs"
									variant="ghost"
									className="w-full justify-start gap-1.5 text-xs"
									onClick={() => choose(browserTz)}
								>
									<LocateFixedIcon className="size-3.5 text-muted-foreground" />
									<span className="truncate">Use local timezone ({browserTz})</span>
								</Button>
							</div>
						)}
						<CommandList>
							<CommandEmpty>No timezone found.</CommandEmpty>
							{!trimmedSearch && commonEntries.length > 0 && (
								<CommandGroup heading="Common timezones">
									{commonEntries.map(renderZoneItem)}
								</CommandGroup>
							)}
							<CommandGroup heading={trimmedSearch ? 'Matching timezones' : 'All timezones'}>
								{visible.map(renderZoneItem)}
							</CommandGroup>
						</CommandList>
						{hiddenCount > 0 && (
							<p className="border-t px-2.5 py-1.5 text-muted-foreground text-xs">
								{hiddenCount} more timezones — type a city, region, or UTC offset to narrow.
							</p>
						)}
					</Command>
				) : null}
			</PopoverContent>
		</Popover>
	)
})
