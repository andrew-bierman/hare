// Searchable IANA timezone picker built from shadcn Popover + Command.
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

function supportedTimeZones(): string[] {
	try {
		// Chromium's list leaves UTC out, and Hare offers it as a choice like any other.
		return ['UTC', ...Intl.supportedValuesOf('timeZone').filter((zone) => zone !== 'UTC')]
	} catch {
		return ['UTC']
	}
}

const TIME_ZONES = supportedTimeZones()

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
	return (
		<Popover open={open} onOpenChange={setOpen} modal>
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
					<span className="truncate">{value || 'Select a timezone'}</span>
					<ChevronsUpDownIcon className="opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-(--radix-popover-trigger-width) p-0" align="start">
				<Command>
					<CommandInput placeholder="Search timezones..." className="text-base md:text-sm" />
					<CommandList>
						<CommandEmpty>No timezone found.</CommandEmpty>
						<CommandGroup>
							{TIME_ZONES.map((tz) => (
								<CommandItem
									key={tz}
									value={tz}
									onSelect={() => {
										onChange(tz)
										setOpen(false)
									}}
								>
									<span className="truncate">{tz}</span>
									<CheckIcon className={tz === value ? 'ml-auto' : 'ml-auto opacity-0'} />
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	)
}
