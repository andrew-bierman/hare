// What is done to an agent as a whole (pause, archive, delete), wherever an agent is shown: the "more"
// menu beside it in the lists, and the section at the bottom of its settings.
import { Link } from '@tanstack/react-router'
import {
	ArchiveIcon,
	ArchiveRestoreIcon,
	MoreHorizontalIcon,
	PauseIcon,
	PlayIcon,
	SettingsIcon,
	Trash2Icon,
} from 'lucide-react'
import { type ComponentProps, type ReactNode, useState } from 'react'
import { ConfirmDialog } from '@/components/confirm-button'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { useSetAgentArchived } from '@/lib/agent-archive'
import { useDeleteAgent } from '@/lib/agent-delete'
import { useSetAgentPaused } from '@/lib/agent-pause'
import { useAgent } from '@/lib/use-agent'

type Target = { orgId: string; agentId: string }

export function DeleteAgentDialog({
	orgId,
	agentId,
	name,
	open,
	onOpenChange,
}: Target & { name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const deleteAgent = useDeleteAgent({ orgId, agentId })
	return (
		<ConfirmDialog
			open={open}
			onOpenChange={onOpenChange}
			label="Delete agent"
			title={`Delete ${name}?`}
			description="This removes the agent, its settings, chats, files, schedules, webhooks and workflows. Usage and billing history stay. This cannot be undone. To keep them, archive the agent instead."
			pending={deleteAgent.isPending}
			onConfirm={() => deleteAgent.mutate()}
		/>
	)
}

export function PauseAgentDialog({
	orgId,
	agentId,
	name,
	open,
	onOpenChange,
}: Target & { name: string; open: boolean; onOpenChange: (open: boolean) => void }) {
	const setPaused = useSetAgentPaused({ orgId, agentId })
	return (
		<ConfirmDialog
			open={open}
			onOpenChange={onOpenChange}
			label="Pause agent"
			title={`Pause ${name}?`}
			description="Nobody can chat with it, and schedules, webhooks and workflows stop starting. Workflow runs in progress fail at their next agent step. Its settings and history stay."
			onConfirm={() => setPaused.mutate(true)}
		/>
	)
}

/** The "more" button beside an agent. `children` are the caller's own items, listed first. */
export function AgentMenu({
	orgId,
	agentId,
	trigger,
	children,
	side,
}: Target & {
	/** The button that opens the menu; a ghost "more" icon button unless given. */
	trigger?: (label: string) => ReactNode
	children?: ReactNode
	side?: ComponentProps<typeof DropdownMenuContent>['side']
}) {
	const { agent, archived, canManage } = useAgent(orgId, agentId)
	const [pauseOpen, setPauseOpen] = useState(false)
	const [deleteOpen, setDeleteOpen] = useState(false)
	const setPaused = useSetAgentPaused({ orgId, agentId })
	const setArchived = useSetAgentArchived({ orgId, agentId })
	const name = agent?.name ?? 'this agent'
	const paused = agent?.status === 'suspended'
	const label = `More actions for ${name}`
	return (
		<>
			<DropdownMenu modal={false}>
				<DropdownMenuTrigger asChild>
					{trigger ? (
						trigger(label)
					) : (
						<Button type="button" variant="ghost" size="icon-sm" aria-label={label}>
							<MoreHorizontalIcon />
						</Button>
					)}
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" side={side} className="w-auto min-w-44">
					{children}
					<DropdownMenuItem asChild>
						<Link to="/settings/$agentId" params={{ agentId }}>
							<SettingsIcon />
							Settings
						</Link>
					</DropdownMenuItem>
					{canManage && (
						<>
							<DropdownMenuSeparator />
							{archived ? (
								<DropdownMenuItem
									disabled={setArchived.isPending}
									onSelect={() => setArchived.mutate(false)}
								>
									<ArchiveRestoreIcon />
									Restore agent
								</DropdownMenuItem>
							) : (
								<>
									<DropdownMenuItem
										disabled={setPaused.isPending}
										onSelect={() => (paused ? setPaused.mutate(false) : setPauseOpen(true))}
									>
										{paused ? <PlayIcon /> : <PauseIcon />}
										{paused ? 'Resume agent' : 'Pause agent'}
									</DropdownMenuItem>
									<DropdownMenuItem
										disabled={setArchived.isPending}
										onSelect={() => setArchived.mutate(true)}
									>
										<ArchiveIcon />
										Archive agent
									</DropdownMenuItem>
								</>
							)}
							<DropdownMenuItem variant="destructive" onSelect={() => setDeleteOpen(true)}>
								<Trash2Icon />
								Delete agent
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<PauseAgentDialog
				orgId={orgId}
				agentId={agentId}
				name={name}
				open={pauseOpen}
				onOpenChange={setPauseOpen}
			/>
			<DeleteAgentDialog
				orgId={orgId}
				agentId={agentId}
				name={name}
				open={deleteOpen}
				onOpenChange={setDeleteOpen}
			/>
		</>
	)
}

/** The bottom of an agent's settings: archive (or restore) and delete, each saying what it does. */
export function AgentRemovalSection({ orgId, agentId }: Target) {
	const { agent, archived, canManage } = useAgent(orgId, agentId)
	const [deleteOpen, setDeleteOpen] = useState(false)
	const setArchived = useSetAgentArchived({ orgId, agentId })
	if (!agent || !canManage) return null
	return (
		<section aria-labelledby="agent-removal" className="flex flex-col gap-3 py-6">
			<h2 id="agent-removal" className="font-medium text-base">
				Archive or delete
			</h2>
			<Item variant="outline">
				<ItemContent className="min-w-48">
					<ItemTitle>{archived ? 'Restore this agent' : 'Archive this agent'}</ItemTitle>
					<ItemDescription className="line-clamp-none">
						{archived
							? 'Puts it back in your agents, and its schedules and triggers can run again.'
							: 'Hides it and stops its schedules and triggers. Chats, files and settings are kept, and you can restore it.'}
					</ItemDescription>
				</ItemContent>
				<ItemActions>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={setArchived.isPending}
						onClick={() => setArchived.mutate(!archived)}
					>
						{archived ? <ArchiveRestoreIcon /> : <ArchiveIcon />}
						{archived ? 'Restore agent' : 'Archive agent'}
					</Button>
				</ItemActions>
			</Item>
			<Item variant="outline">
				<ItemContent className="min-w-48">
					<ItemTitle>Delete this agent</ItemTitle>
					<ItemDescription className="line-clamp-none">
						Removes it with its chats, files and settings. This cannot be undone.
					</ItemDescription>
				</ItemContent>
				<ItemActions>
					<Button type="button" variant="destructive" size="sm" onClick={() => setDeleteOpen(true)}>
						<Trash2Icon />
						Delete agent
					</Button>
				</ItemActions>
			</Item>
			<DeleteAgentDialog
				orgId={orgId}
				agentId={agentId}
				name={agent.name}
				open={deleteOpen}
				onOpenChange={setDeleteOpen}
			/>
		</section>
	)
}
