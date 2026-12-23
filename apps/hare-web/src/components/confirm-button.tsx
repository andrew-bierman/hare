// A button for an action that cannot be undone: it opens a dialog naming the consequence and acts only when
// that is confirmed.
import type { ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'

export function ConfirmButton({
	label,
	icon,
	variant = 'destructive',
	size,
	title,
	description,
	pending = false,
	disabled = false,
	onConfirm,
}: {
	label: string
	icon?: ReactNode
	variant?: 'destructive' | 'outline'
	size?: 'sm'
	title: string
	description: ReactNode
	pending?: boolean
	disabled?: boolean
	onConfirm: () => void
}) {
	return (
		<Dialog>
			<DialogTrigger asChild>
				<Button type="button" variant={variant} size={size} disabled={disabled || pending}>
					{pending ? <Spinner /> : icon}
					{label}
				</Button>
			</DialogTrigger>
			<DialogContent showCloseButton={false}>
				<DialogHeader>
					<DialogTitle className="break-words">{title}</DialogTitle>
					<DialogDescription className="break-words">{description}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<DialogClose asChild>
						<Button type="button" variant="outline">
							Cancel
						</Button>
					</DialogClose>
					<DialogClose asChild>
						<Button type="button" variant="destructive" onClick={onConfirm}>
							{label}
						</Button>
					</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}
