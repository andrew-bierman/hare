import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import type { AdminOrg } from './admin-types'

export function GrantCreditsDialog({
	target,
	amount,
	pending,
	onAmountChange,
	onClose,
	onSubmit,
}: {
	target: { org: AdminOrg; ref: string } | null
	amount: string
	pending: boolean
	onAmountChange: (value: string) => void
	onClose: () => void
	onSubmit: () => void
}) {
	return (
		<Dialog open={target !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Grant credits</DialogTitle>
					<DialogDescription>
						Add prepaid credits to {target?.org.name}. Writes an append-only grant entry.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault()
						onSubmit()
					}}
				>
					<Field>
						<FieldLabel htmlFor="grant-amount">Amount (USD)</FieldLabel>
						<Input
							id="grant-amount"
							inputMode="decimal"
							value={amount}
							onChange={(e) => onAmountChange(e.target.value)}
							placeholder="10.00"
							required
						/>
						<FieldDescription>Up to 6 decimal places. Idempotency ref is fixed.</FieldDescription>
					</Field>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending}>
							Grant credits
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}

export function CapsMarkupDialog({
	target,
	capUsd,
	markupBps,
	pending,
	onCapUsdChange,
	onMarkupBpsChange,
	onClose,
	onSubmit,
}: {
	target: AdminOrg | null
	capUsd: string
	markupBps: string
	pending: boolean
	onCapUsdChange: (value: string) => void
	onMarkupBpsChange: (value: string) => void
	onClose: () => void
	onSubmit: () => void
}) {
	return (
		<Dialog open={target !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Caps &amp; markup</DialogTitle>
					<DialogDescription>
						Configure daily spend limit and markup for {target?.name}.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault()
						onSubmit()
					}}
				>
					<Field>
						<FieldLabel htmlFor="daily-cap-usd">Daily cap (USD)</FieldLabel>
						<Input
							id="daily-cap-usd"
							inputMode="decimal"
							value={capUsd}
							onChange={(e) => onCapUsdChange(e.target.value)}
							placeholder="Leave empty for no cap"
						/>
						<FieldDescription>
							Org-wide daily spend cap in USD. Resets at midnight in the organization&apos;s
							timezone.
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="markup-bps">Markup (basis points)</FieldLabel>
						<Input
							id="markup-bps"
							inputMode="numeric"
							value={markupBps}
							onChange={(e) => onMarkupBpsChange(e.target.value)}
							required
						/>
						<FieldDescription>10000 = 1.00× (cost), 12500 = 1.25×.</FieldDescription>
					</Field>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending}>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}
