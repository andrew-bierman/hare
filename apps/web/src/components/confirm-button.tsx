// A dialog for an action that cannot be undone: it names the consequence and acts only when that is confirmed.
// ConfirmButton opens it from a button; ConfirmDialog is opened by its owner, such as a menu item.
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

function ConfirmContent({
	label,
	title,
	description,
	pending = false,
	onConfirm,
}: {
	label: string
	title: string
	description: ReactNode
	pending?: boolean
	onConfirm: () => void
}) {
	return (
		<DialogContent showCloseButton={false}>
			<DialogHeader>
				<DialogTitle className="wrap-anywhere break-words">{title}</DialogTitle>
				<DialogDescription className="wrap-anywhere break-words">{description}</DialogDescription>
			</DialogHeader>
			<DialogFooter>
				<DialogClose asChild>
					<Button type="button" variant="outline">
						Cancel
					</Button>
				</DialogClose>
				<DialogClose asChild>
					<Button type="button" variant="destructive" disabled={pending} onClick={onConfirm}>
						{pending ? <Spinner /> : null}
						{label}
					</Button>
				</DialogClose>
			</DialogFooter>
		</DialogContent>
	)
}

export function ConfirmDialog({
	open,
	onOpenChange,
	...content
}: {
	open: boolean
	onOpenChange: (open: boolean) => void
	label: string
	title: string
	description: ReactNode
	pending?: boolean
	onConfirm: () => void
}) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<ConfirmContent {...content} />
		</Dialog>
	)
}

export function ConfirmButton({
	label,
	ariaLabel,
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
	ariaLabel?: string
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
				<Button
					type="button"
					variant={variant}
					size={size}
					aria-label={ariaLabel}
					disabled={disabled || pending}
				>
					{pending ? <Spinner /> : icon}
					{label}
				</Button>
			</DialogTrigger>
			<ConfirmContent
				label={label}
				title={title}
				description={description}
				pending={pending}
				onConfirm={onConfirm}
			/>
		</Dialog>
	)
}
