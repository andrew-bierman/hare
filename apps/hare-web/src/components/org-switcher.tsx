import { useQueryClient } from '@tanstack/react-query'
import { Building2Icon, CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react'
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
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { authClient } from '@/lib/auth-client'

const slugify = (name: string) =>
	`${name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 40)}-${crypto.randomUUID().slice(0, 6)}`

/** shadcn block sidebar-07 TeamSwitcher over the user's orgs: switches the active one, or creates one. */
export function OrgSwitcher() {
	const { isMobile } = useSidebar()
	const queryClient = useQueryClient()
	const { data: orgs } = authClient.useListOrganizations()
	const { data: active, isPending } = authClient.useActiveOrganization()
	const [creating, setCreating] = useState(false)

	async function switchTo(organizationId: string) {
		await authClient.organization.setActive({ organizationId })
		await queryClient.invalidateQueries()
	}

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton
							size="lg"
							className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						>
							<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
								<Building2Icon className="size-4" />
							</div>
							<div className="grid flex-1 text-left text-sm leading-tight">
								{isPending ? (
									<Skeleton className="h-4 w-24" />
								) : (
									<span className="truncate font-medium">
										{active?.name ?? 'Select organization'}
									</span>
								)}
								<span className="truncate text-xs">Organization</span>
							</div>
							<ChevronsUpDownIcon className="ml-auto" />
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
						align="start"
						side={isMobile ? 'bottom' : 'right'}
						sideOffset={4}
					>
						<DropdownMenuLabel className="text-xs text-muted-foreground">
							Organizations
						</DropdownMenuLabel>
						{orgs?.map((org) => (
							<DropdownMenuItem
								key={org.id}
								onSelect={() => switchTo(org.id)}
								className="gap-2 p-2"
							>
								<div className="flex size-6 items-center justify-center rounded-md border">
									<Building2Icon className="size-3.5" />
								</div>
								<span className="truncate">{org.name}</span>
								{org.id === active?.id ? <CheckIcon className="ml-auto" /> : null}
							</DropdownMenuItem>
						))}
						<DropdownMenuSeparator />
						<DropdownMenuItem onSelect={() => setCreating(true)} className="gap-2 p-2">
							<div className="flex size-6 items-center justify-center rounded-md border bg-transparent">
								<PlusIcon className="size-4" />
							</div>
							<div className="font-medium text-muted-foreground">Create organization</div>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<CreateOrgDialog open={creating} onOpenChange={setCreating} />
			</SidebarMenuItem>
		</SidebarMenu>
	)
}

function CreateOrgDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const queryClient = useQueryClient()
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
		await queryClient.invalidateQueries()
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
