// shadcn block sidebar-07 NavUser: the signed-in user, theme and sign out.
import { ACCOUNT_CLOSING_MESSAGE } from '@hare/kit/browser'
import { useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import {
	LogOutIcon,
	MonitorIcon,
	MoonIcon,
	PlugIcon,
	ShieldIcon,
	SunIcon,
	Trash2Icon,
	UserRoundIcon,
} from 'lucide-react'
import { useTheme } from 'next-themes'
import { memo, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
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
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	useSidebar,
} from '@/components/ui/sidebar'
import { Spinner } from '@/components/ui/spinner'
import { useVoiceCall } from '@/components/voice-call'
import { APPLE_ACCESS_REMAINS, deleteAccount, deleteAccountErrorMessage } from '@/lib/account'
import { authClient } from '@/lib/auth-client'
import { clearOfflineCache } from '@/lib/db'
import { endBrowserPush } from '@/lib/push'

const initials = (name: string) =>
	name
		.split(/\s+/)
		.map((part) => part[0])
		.join('')
		.slice(0, 2)
		.toUpperCase()

export const DeleteAccountConfirmation = memo(function DeleteAccountConfirmation({
	pending = false,
	error = null,
	onCancel,
	onConfirm,
	onSignOut,
}: {
	pending?: boolean
	error?: string | null
	onCancel?: () => void
	onConfirm?: () => void
	onSignOut?: () => void
}) {
	// The request is recorded and the account closed: there is nothing left to choose, and nothing failed.
	if (error === ACCOUNT_CLOSING_MESSAGE) {
		return (
			<>
				<DialogHeader>
					<DialogTitle>Delete account</DialogTitle>
					<DialogDescription>{error}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button type="button" onClick={onSignOut}>
						<LogOutIcon />
						Sign out
					</Button>
				</DialogFooter>
			</>
		)
	}
	return (
		<>
			<DialogHeader>
				<DialogTitle>Delete account</DialogTitle>
				<DialogDescription>
					This permanently deletes your account, your chats, and every organization only you belong
					to, with its agents, files, memory, skills, schedules, webhooks and keys. This cannot be
					undone.
				</DialogDescription>
				<DialogDescription>
					Organizations with other members stay, with their agents but without your chats, the
					webhooks that send to you, or the invitations you sent. If you are the only owner, another
					member becomes owner.
				</DialogDescription>
				<DialogDescription>
					We keep billing records: amounts, dates, models, usage and internal IDs. They do not
					include your name, email or anything you wrote. Our{' '}
					<a href="/privacy" target="_blank" rel="noreferrer" className="underline">
						privacy policy
					</a>{' '}
					lists everything we keep.
				</DialogDescription>
			</DialogHeader>
			{error ? (
				<p
					role="alert"
					className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
				>
					{error}
				</p>
			) : null}
			<DialogFooter>
				<Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
					Cancel
				</Button>
				<Button type="button" variant="destructive" disabled={pending} onClick={onConfirm}>
					{pending ? <Spinner /> : <Trash2Icon />}
					{pending ? 'Deleting…' : 'Delete account'}
				</Button>
			</DialogFooter>
		</>
	)
})

export const NavUser = memo(function NavUser({
	user,
	isPlatformAdmin,
}: {
	user: { name: string; email: string; image?: string | null }
	isPlatformAdmin: boolean
}) {
	const { isMobile } = useSidebar()
	const { theme, setTheme } = useTheme()
	const router = useRouter()
	const queryClient = useQueryClient()
	const { endCall } = useVoiceCall()
	const [deleteOpen, setDeleteOpen] = useState(false)
	const [deletePending, setDeletePending] = useState(false)
	const [deleteError, setDeleteError] = useState<string | null>(null)

	async function signOut() {
		// The call belongs to this member, and its controls go away with the signed-in shell.
		endCall()
		const { error } = await authClient.signOut()
		if (error) {
			toast.error(error.message || 'Could not sign out. You are still signed in.')
			return
		}
		await endBrowserPush()
		queryClient.clear()
		await clearOfflineCache()
		await router.invalidate()
	}

	// Their session is over already, so this ends here whether or not the server can be told.
	async function leaveClosedAccount() {
		await endSessionLocally()
		await router.navigate({ to: '/sign-in', search: { error: undefined } })
	}

	async function endSessionLocally() {
		endCall()
		try {
			await authClient.signOut()
		} catch {
			// Deleting the account already revoked the session; local cleanup still signs the user out.
		}
		await endBrowserPush()
		queryClient.clear()
		await clearOfflineCache()
		setDeleteOpen(false)
		await router.invalidate()
	}

	function openDeleteAccount() {
		setDeleteError(null)
		setDeleteOpen(true)
	}

	async function confirmDeleteAccount() {
		setDeletePending(true)
		setDeleteError(null)
		try {
			try {
				const { appleAccessRemains } = await deleteAccount()
				// Stays until it is closed: nothing else will say it again.
				if (appleAccessRemains) toast.info(APPLE_ACCESS_REMAINS, { duration: Infinity })
			} catch (error) {
				setDeleteError(deleteAccountErrorMessage(error))
				return
			}
			await endSessionLocally()
			await router.navigate({ to: '/' })
		} finally {
			setDeletePending(false)
		}
	}

	// An email-link account has no name, so the email stands in for it.
	const name = user.name.trim()
	const label = name || user.email
	const userInitials = useMemo(() => initials(label), [label])
	const identity = (
		<>
			<Avatar className="h-8 w-8 rounded-lg">
				<AvatarImage src={user.image ?? undefined} alt={label} />
				<AvatarFallback className="rounded-lg">{userInitials}</AvatarFallback>
			</Avatar>
			<div className="grid flex-1 text-left text-sm leading-tight">
				<span className="truncate font-medium" title={label}>
					{label}
				</span>
				{name && (
					<span className="truncate text-xs" title={user.email}>
						{user.email}
					</span>
				)}
			</div>
		</>
	)

	return (
		<SidebarMenu>
			<SidebarMenuItem>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<SidebarMenuButton
							size="lg"
							className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						>
							<Avatar className="h-8 w-8 rounded-lg">
								<AvatarImage src={user.image ?? undefined} alt="" />
								<AvatarFallback className="rounded-lg">{userInitials}</AvatarFallback>
							</Avatar>
							<span className="truncate font-medium" title={label}>
								{label}
							</span>
							{name && <span className="sr-only">, {user.email}</span>}
						</SidebarMenuButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						className="w-(--radix-dropdown-menu-trigger-width) min-w-56"
						side={isMobile ? 'bottom' : 'right'}
						align="end"
						sideOffset={4}
					>
						<DropdownMenuLabel className="p-0 font-normal">
							<div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
								{identity}
							</div>
						</DropdownMenuLabel>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem asChild>
								<Link to="/account">
									<UserRoundIcon />
									Account settings
								</Link>
							</DropdownMenuItem>
							<DropdownMenuItem asChild>
								<Link to="/connected-apps">
									<PlugIcon />
									Connected apps
								</Link>
							</DropdownMenuItem>
							{isPlatformAdmin && (
								<DropdownMenuItem asChild>
									<Link to="/admin">
										<ShieldIcon />
										Admin
									</Link>
								</DropdownMenuItem>
							)}
							<DropdownMenuSub>
								<DropdownMenuSubTrigger>
									<SunIcon />
									Theme
								</DropdownMenuSubTrigger>
								<DropdownMenuSubContent>
									<DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
										<DropdownMenuRadioItem value="light">
											<SunIcon />
											Light
										</DropdownMenuRadioItem>
										<DropdownMenuRadioItem value="dark">
											<MoonIcon />
											Dark
										</DropdownMenuRadioItem>
										<DropdownMenuRadioItem value="system">
											<MonitorIcon />
											System
										</DropdownMenuRadioItem>
									</DropdownMenuRadioGroup>
								</DropdownMenuSubContent>
							</DropdownMenuSub>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							variant="destructive"
							onSelect={(event) => {
								event.preventDefault()
								openDeleteAccount()
							}}
						>
							<Trash2Icon />
							Delete account
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={signOut}>
							<LogOutIcon />
							Sign out
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				{deleteOpen && (
					<Dialog
						open={deleteOpen}
						onOpenChange={(open) => {
							if (deletePending) return
							if (!open && deleteError === ACCOUNT_CLOSING_MESSAGE) void leaveClosedAccount()
							else setDeleteOpen(open)
						}}
					>
						<DialogContent showCloseButton={false}>
							<DeleteAccountConfirmation
								pending={deletePending}
								error={deleteError}
								onCancel={() => setDeleteOpen(false)}
								onConfirm={() => void confirmDeleteAccount()}
								onSignOut={() => void leaveClosedAccount()}
							/>
						</DialogContent>
					</Dialog>
				)}
			</SidebarMenuItem>
		</SidebarMenu>
	)
})
