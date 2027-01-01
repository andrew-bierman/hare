// A choice from a long list, found by typing: a button showing the current one, opening a searchable list.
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

export function SearchPicker({
	label,
	value,
	options,
	onChange,
}: {
	label: string
	value: string
	/** Value and name, in the order shown. */
	options: readonly (readonly [string, string])[]
	onChange: (value: string) => void
}) {
	const [open, setOpen] = useState(false)
	const current = options.find(([option]) => option === value)?.[1] ?? value
	return (
		<Popover open={open} onOpenChange={setOpen} modal>
			<PopoverTrigger asChild>
				<Button
					type="button"
					variant="outline"
					size="sm"
					role="combobox"
					aria-label={label}
					aria-expanded={open}
					className="font-normal"
				>
					{current}
					<ChevronsUpDownIcon className="opacity-50" />
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-64 p-0" align="start">
				<Command>
					<CommandInput placeholder="Search..." className="text-base md:text-sm" />
					<CommandList>
						<CommandEmpty>Nothing found.</CommandEmpty>
						<CommandGroup>
							{options.map(([option, name]) => (
								<CommandItem
									key={option}
									value={option}
									keywords={[name]}
									onSelect={() => {
										onChange(option)
										setOpen(false)
									}}
								>
									{name}
									<CheckIcon className={option === value ? 'ml-auto' : 'ml-auto opacity-0'} />
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	)
}
