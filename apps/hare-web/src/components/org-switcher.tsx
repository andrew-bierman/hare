import { CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { authClient } from '@/lib/auth-client'

const slugify = (name: string) =>
	`${name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 40)}-${crypto.randomUUID().slice(0, 6)}`

/** Lists the user's orgs, switches the active one, and opens "Create organization". */
export function OrgSwitcher() {
	const { data: orgs } = authClient.useListOrganizations()
	const { data: active } = authClient.useActiveOrganization()
	const [creating, setCreating] = useState(false)

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button variant="outline" className="w-56 justify-between">
						<span className="truncate">{active?.name ?? 'Select organization'}</span>
						<ChevronsUpDownIcon />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent className="w-56" align="start">
					<DropdownMenuLabel>Organizations</DropdownMenuLabel>
					{orgs?.map((org) => (
						<DropdownMenuItem
							key={org.id}
							onSelect={() => authClient.organization.setActive({ organizationId: org.id })}
						>
							<span className="truncate">{org.name}</span>
							{org.id === active?.id ? <CheckIcon className="ml-auto" /> : null}
						</DropdownMenuItem>
					))}
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => setCreating(true)}>
						<PlusIcon />
						Create organization
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<CreateOrgDialog open={creating} onOpenChange={setCreating} />
		</>
	)
}

function CreateOrgDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const [error, setError] = useState<string>()
	const [pending, setPending] = useState(false)

	async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
		if (!name) return
		setPending(true)
		const { error } = await authClient.organization.create({ name, slug: slugify(name) })
		setPending(false)
		if (error) return setError(error.message ?? 'Could not create the organization.')
		setError(undefined)
		props.onOpenChange(false)
	}

	return (
		<Dialog open={props.open} onOpenChange={props.onOpenChange}>
			<DialogContent>
				<form onSubmit={onSubmit}>
					<DialogHeader>
						<DialogTitle>Create organization</DialogTitle>
						<DialogDescription>
							Agents, members and billing belong to an organization. You become its owner.
						</DialogDescription>
					</DialogHeader>
					<FieldGroup className="py-4">
						<Field>
							<FieldLabel htmlFor="org-name">Name</FieldLabel>
							<Input id="org-name" name="name" required maxLength={80} />
							{error ? <FieldError>{error}</FieldError> : null}
						</Field>
					</FieldGroup>
					<DialogFooter>
						<Button type="submit" disabled={pending}>
							Create
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}
