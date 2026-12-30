// Lazy-loaded keyboard shortcuts reference dialog opened via `?` or the command palette.
import { memo } from 'react'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Kbd, KbdGroup } from '@/components/ui/kbd'
import { KEYBOARD_SHORTCUT_GROUPS } from '@/lib/command-palette'

const ADMIN_SHORTCUT_GROUPS = KEYBOARD_SHORTCUT_GROUPS.map((group) =>
	group.title === 'Navigation'
		? {
				...group,
				shortcuts: [
					...group.shortcuts,
					{
						keys: ['G', 'D'],
						label: 'Go to Admin',
						description: 'Open the Hare platform console',
					},
				],
			}
		: group,
)

export const KeyboardShortcutsDialog = memo(function KeyboardShortcutsDialog({
	open,
	onOpenChange,
	isPlatformAdmin,
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	isPlatformAdmin: boolean
}) {
	const groups = isPlatformAdmin ? ADMIN_SHORTCUT_GROUPS : KEYBOARD_SHORTCUT_GROUPS

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>Keyboard shortcuts</DialogTitle>
					<DialogDescription>
						Navigate workspaces, switch agents, and control chats without leaving the keyboard.
					</DialogDescription>
				</DialogHeader>
				<div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1">
					{groups.map((group) => (
						<section key={group.title} className="space-y-2">
							<h2 className="font-medium text-muted-foreground text-xs uppercase tracking-wider">
								{group.title}
							</h2>
							<div className="divide-y rounded-lg border">
								{group.shortcuts.map((shortcut) => (
									<div
										key={shortcut.label}
										className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
									>
										<div className="min-w-0">
											<div className="font-medium leading-tight">{shortcut.label}</div>
											<p className="text-muted-foreground text-xs">{shortcut.description}</p>
										</div>
										<KbdGroup className="shrink-0">
											{shortcut.keys.map((key) => (
												<Kbd key={`${shortcut.label}-${key}`}>{key}</Kbd>
											))}
										</KbdGroup>
									</div>
								))}
							</div>
						</section>
					))}
				</div>
			</DialogContent>
		</Dialog>
	)
})
