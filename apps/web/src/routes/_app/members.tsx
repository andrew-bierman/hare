import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { CopyIcon, LinkIcon, MailIcon, SearchIcon, Trash2Icon, UserIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { MemberMenu } from '@/components/member-menu'
import { SiteHeader } from '@/components/site-header'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemFooter,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from '@/components/ui/item'
import { Separator } from '@/components/ui/separator'
import { Skeleton } from '@/components/ui/skeleton'
import {
	createInviteLinkRequest,
	inviteByEmailRequest,
	memberActions,
	membersQuery,
	revokeInviteRequest,
	roleLabel,
} from '@/lib/member-queries'
import { useMembersLive } from '@/lib/db'
import { prefetchOnClient } from '@/lib/route-prefetch'

export const Route = createFileRoute('/_app/members')({
	head: () => ({ meta: [{ title: 'Members · Hare' }] }),
	loader: ({ context }) => {
		const orgId = context.session.session.activeOrganizationId
		if (!orgId) return null
		return prefetchOnClient({ queryClient: context.queryClient, query: membersQuery(orgId) })
	},
	component: MembersPage,
})

function inviteUrl(invitationId: string) {
	return `${window.location.origin}/invite/${invitationId}`
}

/** Focuses a field with its text selected, ready for a copy shortcut. */
function selectText(input: HTMLInputElement | null) {
	input?.focus()
	input?.select()
}

function MembersPage() {
	const queryClient = useQueryClient()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const query = membersQuery(orgId)
	const list = useQuery(query)
	const { data, isPending, isError } = list
	const liveMembers = useMembersLive(orgId)
	const members = useMemo(
		() => liveMembers.data ?? data?.members ?? [],
		[liveMembers.data, data?.members],
	)
	const [memberSearch, setMemberSearch] = useState('')
	const filteredMembers = useMemo(() => {
		const q = memberSearch.trim().toLowerCase()
		if (!q) return members
		return members.filter(
			(m) =>
				m.name.toLowerCase().includes(q) ||
				m.email.toLowerCase().includes(q) ||
				roleLabel(m.role).toLowerCase().includes(q),
		)
	}, [members, memberSearch])
	const canManage = data ? AGENT_ADMIN_ROLES.includes(data.role) : false

	/** The invite whose link the browser would not copy, shown to copy by hand. */
	const [uncopied, setUncopied] = useState<string | null>(null)
	const copyInviteLink = async (invitationId: string) => {
		try {
			await navigator.clipboard.writeText(inviteUrl(invitationId))
			setUncopied(null)
			toast.success('Invite link copied to clipboard')
		} catch {
			setUncopied(invitationId)
		}
	}

	const createMutation = useMutation({
		mutationFn: () => createInviteLinkRequest(orgId),
		onSuccess: async (inv) => {
			await queryClient.invalidateQueries({ queryKey: query.queryKey })
			await copyInviteLink(inv.id)
		},
		onError: (err) => {
			toast.error(err.message || 'Could not create invite link')
		},
	})

	const [inviteEmail, setInviteEmail] = useState('')
	const emailInviteMutation = useMutation({
		mutationFn: (email: string) => inviteByEmailRequest(orgId, email),
		onSuccess: async (inv) => {
			await queryClient.invalidateQueries({ queryKey: query.queryKey })
			setInviteEmail('')
			toast.success(`Invitation emailed to ${inv.email}`)
		},
		onError: (err) => {
			toast.error(err.message || 'Could not send the invitation')
		},
	})

	const revokeMutation = useMutation({
		mutationFn: (invitationId: string) => revokeInviteRequest(orgId, invitationId),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: query.queryKey })
			toast.success('Invite revoked')
		},
		onError: (err) => {
			toast.error(err.message || 'Could not revoke invite')
		},
	})

	return (
		<>
			<SiteHeader title="Members">
				{canManage ? (
					<Button
						size="sm"
						disabled={createMutation.isPending}
						onClick={() => createMutation.mutate()}
					>
						<LinkIcon />
						Create invite link
					</Button>
				) : null}
			</SiteHeader>
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				{isPending ? (
					<ItemGroup>
						{[0, 1, 2].map((i) => (
							<Skeleton key={i} className="h-16 w-full" />
						))}
					</ItemGroup>
				) : isError ? (
					<LoadError title="Could not load members" query={list} />
				) : (
					<>
						<div className="flex flex-col gap-3">
							<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
								<h2 className="text-sm font-medium text-muted-foreground">Members</h2>
								{members.length > 1 && (
									<div className="relative max-w-xs flex-1">
										<SearchIcon
											aria-hidden="true"
											className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
										/>
										<Input
											value={memberSearch}
											onChange={(e) => setMemberSearch(e.target.value)}
											placeholder="Filter members by name, email, or role…"
											aria-label="Filter members"
											className="pl-8"
										/>
									</div>
								)}
							</div>
							{filteredMembers.length === 0 ? (
								<p className="text-sm text-muted-foreground">No members match this filter.</p>
							) : (
								<ItemGroup>
									{filteredMembers.map((m) => (
										<Item key={m.id} variant="outline">
											<ItemMedia>
												<Avatar className="size-8">
													<AvatarImage src={m.image ?? undefined} alt={m.name} />
													<AvatarFallback>
														<UserIcon className="size-4" />
													</AvatarFallback>
												</Avatar>
											</ItemMedia>
											<ItemContent>
												<ItemTitle title={m.name}>{m.name}</ItemTitle>
												<ItemDescription>{m.email}</ItemDescription>
											</ItemContent>
											<ItemActions>
												<Badge variant={m.role === 'member' ? 'secondary' : 'default'}>
													{roleLabel(m.role)}
												</Badge>
												<MemberMenu
													orgId={orgId}
													member={m}
													actions={memberActions({
														viewer: { userId: session.user.id, role: data.role },
														member: m,
														members,
													})}
												/>
											</ItemActions>
										</Item>
									))}
								</ItemGroup>
							)}
						</div>

						{canManage || data.invitations.length > 0 ? (
							<>
								<Separator />
								<div className="flex flex-col gap-3">
									<h2 className="text-sm font-medium text-muted-foreground">Pending invites</h2>
									{canManage ? (
										<form
											className="flex flex-wrap items-end gap-2"
											onSubmit={(event) => {
												event.preventDefault()
												emailInviteMutation.mutate(inviteEmail.trim())
											}}
										>
											<Field className="min-w-56 flex-1">
												<FieldLabel htmlFor="invite-email">Invite by email</FieldLabel>
												<Input
													id="invite-email"
													type="email"
													autoComplete="off"
													placeholder="name@example.com"
													required
													value={inviteEmail}
													onChange={(event) => setInviteEmail(event.target.value)}
													disabled={emailInviteMutation.isPending}
												/>
											</Field>
											<Button
												type="submit"
												variant="outline"
												disabled={emailInviteMutation.isPending}
											>
												<MailIcon />
												Send invite
											</Button>
										</form>
									) : null}
									{data.invitations.length === 0 ? (
										<p className="text-sm text-muted-foreground">
											No pending invites. Invite someone by email or create an invite link.
										</p>
									) : (
										<ItemGroup>
											{data.invitations.map((inv) => (
												<Item key={inv.id} variant="outline">
													<ItemMedia variant="icon">
														{inv.email ? <MailIcon /> : <LinkIcon />}
													</ItemMedia>
													<ItemContent>
														<ItemTitle>{inv.email ?? 'Member invite'}</ItemTitle>
														<ItemDescription>
															Expires <LocalDateTime value={inv.expiresAt} />
														</ItemDescription>
													</ItemContent>
													<ItemActions className="basis-full sm:basis-auto">
														<Badge variant="outline">{roleLabel(inv.role)}</Badge>
														<Button
															variant="outline"
															size="sm"
															onClick={() => copyInviteLink(inv.id)}
														>
															<CopyIcon />
															Copy
														</Button>
														{canManage ? (
															<ConfirmButton
																label="Revoke"
																icon={<Trash2Icon />}
																variant="outline"
																size="sm"
																title={
																	inv.email
																		? `Revoke invite for ${inv.email}?`
																		: 'Revoke this invite link?'
																}
																description={
																	inv.email
																		? 'The invitation link stops working right away and they will not be able to join with it.'
																		: 'This invite link stops working right away and cannot be used to join.'
																}
																pending={revokeMutation.isPending}
																onConfirm={() => revokeMutation.mutate(inv.id)}
															/>
														) : null}
													</ItemActions>
													{uncopied === inv.id ? (
														<ItemFooter>
															<Field>
																<FieldLabel htmlFor={`link-${inv.id}`}>
																	Copy this link yourself
																</FieldLabel>
																<Input
																	id={`link-${inv.id}`}
																	ref={selectText}
																	readOnly
																	value={inviteUrl(inv.id)}
																/>
															</Field>
														</ItemFooter>
													) : null}
												</Item>
											))}
										</ItemGroup>
									)}
								</div>
							</>
						) : null}
					</>
				)}
			</div>
		</>
	)
}
