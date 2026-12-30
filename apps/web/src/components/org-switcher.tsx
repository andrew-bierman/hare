import { useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { Building2Icon, CheckIcon, ChevronsUpDownIcon, PlusIcon } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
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
import { Kbd } from '@/components/ui/kbd'
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { authClient } from '@/lib/auth-client'
import { useHareDb, useOrgsLive } from '@/lib/db'
import {
	OPEN_ORG_SWITCHER_EVENT,
	orderOrgsForSwitcher,
	readRecentOrgIds,
	recordRecentOrgId,
	resolveOrgHotkey,
} from '@/lib/org-switcher'
import { sessionQuery } from '@/lib/session'

const slugify = (name: string) =>
	`${name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')
		.slice(0, 40)}-${crypto.randomUUID().slice(0, 6)}`

const EMPTY_ORGS: Array<{ id: string; name: string }> = []

/**
 * Moves the app to the session's new active org. Pages read the org from the route context, which the
 * guards fill from the cached session: refetch that first, then run the guards again.
 */
export function useShowActiveOrg() {
	const queryClient = useQueryClient()
	const router = useRouter()
	return useCallback(async () => {
		await queryClient.fetchQuery({ ...sessionQuery, staleTime: 0 })
		// An agent belongs to one org, so its pages have nothing to show in another.
		if (router.state.matches.some((match) => 'agentId' in match.params)) {
			await router.navigate({ to: '/agents' })
		}
		await router.invalidate()
		await queryClient.invalidateQueries()
	}, [queryClient, router])
}

/** shadcn block sidebar-07 TeamSwitcher over the user's orgs: switches the active one, or creates one. */
export const OrgSwitcher = memo(function OrgSwitcher() {
	const { isMobile } = useSidebar()
	const showActiveOrg = useShowActiveOrg()
	const { data: betterAuthOrgs } = authClient.useListOrganizations()
	const liveOrgs = useOrgsLive()
	const orgs = liveOrgs.data.length > 0 ? liveOrgs.data : (betterAuthOrgs ?? EMPTY_ORGS)
	const { data: active, isPending } = authClient.useActiveOrganization()
	const [creating, setCreating] = useState(false)
	const [menuOpen, setMenuOpen] = useState(false)
	const [recentIds, setRecentIds] = useState<string[]>(() =>
		typeof localStorage === 'undefined' ? [] : readRecentOrgIds(localStorage),
	)
	const ordered = useMemo(
		() => orderOrgsForSwitcher<{ id: string; name: string }>(orgs, recentIds, active?.id),
		[orgs, recentIds, active?.id],
	)

	// Track the org in use so the switcher can list recently used orgs first.
	useEffect(() => {
		if (active?.id) setRecentIds(recordRecentOrgId(active.id, localStorage))
	}, [active?.id])

	// `g o` opens the switcher from anywhere in the workspace.
	useEffect(() => {
		const open = () => setMenuOpen(true)
		window.addEventListener(OPEN_ORG_SWITCHER_EVENT, open)
		return () => window.removeEventListener(OPEN_ORG_SWITCHER_EVENT, open)
	}, [])

	const switchTo = useCallback(
		async (organizationId: string) => {
			try {
				const { error } = await authClient.organization.setActive({ organizationId })
				if (error) throw new Error(error.message)
				await showActiveOrg()
			} catch (error) {
				toast.error(
					(error instanceof Error && error.message) || 'Could not switch the organization.',
				)
			}
		},
		[showActiveOrg],
	)

	const onMenuKeyDown = useCallback(
		(event: React.KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || event.altKey) return
			const org = resolveOrgHotkey(event.key, ordered)
			if (!org) return
			event.preventDefault()
			setMenuOpen(false)
			if (org.id !== active?.id) void switchTo(org.id)
		},
		[active?.id, ordered, switchTo],
	)

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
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
						onKeyDown={onMenuKeyDown}
					>
						<DropdownMenuLabel className="text-xs text-muted-foreground">
							Organizations
						</DropdownMenuLabel>
						{ordered.map((org) => (
							<DropdownMenuItem
								key={org.id}
								onSelect={() => switchTo(org.id)}
								className="gap-2 p-2"
							>
								<div className="flex size-6 items-center justify-center rounded-md border">
									<Building2Icon className="size-3.5" />
								</div>
								<span className="truncate">{org.name}</span>
								{org.hotkey ? <span className="sr-only">Press {org.hotkey}</span> : null}
								{org.isActive ? <CheckIcon className="ml-auto" /> : null}
								{org.hotkey && !org.isActive ? (
									<Kbd className="ml-auto" aria-hidden>
										{org.hotkey}
									</Kbd>
								) : null}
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
				{creating ? <CreateOrgDialog open onOpenChange={setCreating} /> : null}
			</SidebarMenuItem>
		</SidebarMenu>
	)
})

function CreateOrgDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const db = useHareDb()
	const showActiveOrg = useShowActiveOrg()
	const [error, setError] = useState<string>()
	const [pending, setPending] = useState(false)

	async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const name = String(new FormData(event.currentTarget).get('name') ?? '').trim()
		if (!name) return
		setPending(true)
		try {
			const tx = db.orgs().insert({
				id: `optimistic:${crypto.randomUUID()}`,
				name,
				slug: slugify(name),
			})
			await tx.when('settled')
			setError(undefined)
			props.onOpenChange(false)
			await showActiveOrg()
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Could not create the organization.')
		} finally {
			setPending(false)
		}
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
