// What the viewer may do to one member of the organization: change their role, remove them, or leave.
import type { OrgRole } from '@hare/core/schemas'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { MoreHorizontalIcon } from 'lucide-react'
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { useShowActiveOrg } from '@/components/org-switcher'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogClose,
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
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
	leaveOrganizationRequest,
	type memberActions,
	membersQuery,
	removeMemberRequest,
	setMemberRoleRequest,
} from '@/lib/member-queries'
import { useHareDb } from '@/lib/db'

/** Org roles as people read them. Better Auth's `admin` org role is shown as Manager so it isn't
 * confused with the hare platform super admin. */
export function roleLabel(role: string) {
	return role === 'owner'
		? 'Owner'
		: role === 'admin'
			? 'Manager'
			: role === 'member'
				? 'Member'
				: role
}

const ROLE_MEANING: Record<OrgRole, string> = {
	owner: 'Owners can do everything, including removing other owners.',
	admin:
		'Managers can change agents and settings, invite people, and manage members who are not owners.',
	member: 'Members can use agents, but not change them or manage people.',
}

type Choice = { kind: 'role'; role: OrgRole } | { kind: 'remove' } | { kind: 'leave' }

export function MemberMenu({
	orgId,
	member,
	actions,
}: {
	orgId: string
	member: { id: string; name: string; email: string }
	actions: ReturnType<typeof memberActions>
}) {
	const queryClient = useQueryClient()
	const db = useHareDb()
	const showActiveOrg = useShowActiveOrg()
	const trigger = useRef<HTMLButtonElement>(null)
	const [choice, setChoice] = useState<Choice | null>(null)
	// Kept while the dialog closes, so its words do not vanish first.
	const [open, setOpen] = useState(false)
	const person = member.name || member.email
	const refresh = () => queryClient.invalidateQueries({ queryKey: membersQuery(orgId).queryKey })
	const act = useMutation({
		mutationFn: async (chosen: Choice) => {
			if (chosen.kind === 'leave') {
				await leaveOrganizationRequest(orgId)
				return
			}
			const members = db.members(orgId)
			if (chosen.kind === 'role') {
				if (members.has(member.id)) {
					await members
						.update(member.id, (draft) => {
							draft.role = chosen.role
						})
						.when('settled')
					return
				}
				await setMemberRoleRequest({
					organizationId: orgId,
					memberId: member.id,
					role: chosen.role,
				})
				return
			}
			if (members.has(member.id)) {
				await members.delete(member.id).when('settled')
				return
			}
			await removeMemberRequest({ organizationId: orgId, memberId: member.id })
		},
		onSuccess: async (_, chosen) => {
			setOpen(false)
			if (chosen.kind === 'leave') {
				toast.success('You left the organization')
				await showActiveOrg()
				return
			}
			toast.success(
				chosen.kind === 'remove'
					? `Removed ${person}`
					: `${person} is now ${roleLabel(chosen.role).toLowerCase()}`,
			)
			await refresh()
		},
		// Someone else may have changed the member first, so show the list as it is now.
		onError: async (error) => {
			setOpen(false)
			toast.error(error.message)
			await refresh()
		},
	})
	if (actions.roles.length === 0 && !actions.canRemove && actions.leave === 'no') return null
	const ask = (next: Choice) => {
		setChoice(next)
		setOpen(true)
	}
	const words = choice && dialogWords({ choice, person })
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button ref={trigger} variant="ghost" size="icon-sm" aria-label={`Actions for ${person}`}>
						<MoreHorizontalIcon />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-auto max-w-64">
					{actions.roles.map((role) => (
						<DropdownMenuItem key={role} onSelect={() => ask({ kind: 'role', role })}>
							Make {roleLabel(role).toLowerCase()}
						</DropdownMenuItem>
					))}
					{actions.canRemove && (
						<DropdownMenuItem variant="destructive" onSelect={() => ask({ kind: 'remove' })}>
							Remove
						</DropdownMenuItem>
					)}
					{actions.leave !== 'no' && (
						<DropdownMenuItem
							variant="destructive"
							disabled={actions.leave === 'only-owner'}
							onSelect={() => ask({ kind: 'leave' })}
						>
							Leave organization
						</DropdownMenuItem>
					)}
					{actions.leave === 'only-owner' && (
						<p className="px-2 py-1.5 text-muted-foreground text-xs">
							You are the only owner. Make someone else an owner first.
						</p>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent
					showCloseButton={false}
					onCloseAutoFocus={(event) => {
						event.preventDefault()
						trigger.current?.focus()
					}}
				>
					<DialogHeader>
						<DialogTitle className="break-words">{words?.title}</DialogTitle>
						<DialogDescription className="break-words">{words?.description}</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<DialogClose asChild>
							<Button type="button" variant="outline">
								Cancel
							</Button>
						</DialogClose>
						<Button
							type="button"
							variant={choice?.kind === 'role' ? 'default' : 'destructive'}
							disabled={act.isPending}
							onClick={() => choice && act.mutate(choice)}
						>
							{words?.confirm}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	)
}

function dialogWords({ choice, person }: { choice: Choice; person: string }) {
	if (choice.kind === 'role') {
		const role = roleLabel(choice.role).toLowerCase()
		return {
			title: `Make ${person} ${role}?`,
			description: ROLE_MEANING[choice.role],
			confirm: `Make ${role}`,
		}
	}
	if (choice.kind === 'remove')
		return {
			title: `Remove ${person}?`,
			description: 'They lose access to this organization and its agents at once.',
			confirm: 'Remove',
		}
	return {
		title: 'Leave this organization?',
		description: 'You lose access to its agents at once. Someone has to invite you to come back.',
		confirm: 'Leave organization',
	}
}
