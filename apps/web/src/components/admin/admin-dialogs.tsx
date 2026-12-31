import { useMemo } from 'react'
import { Button } from '@/components/ui/button'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { evaluateCapsMarkupPreview, evaluateGrantPreview } from '@/lib/admin-dialogs-ux'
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
	const preview = useMemo(
		() =>
			evaluateGrantPreview({
				rawAmount: amount,
				currentBalanceMicroUsd: target?.org.balanceMicroUsd ?? 0,
			}),
		[amount, target?.org.balanceMicroUsd],
	)
	const canSubmit = !pending && preview.error === null && preview.deltaMicroUsd !== null

	return (
		<Dialog open={target !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Grant credits</DialogTitle>
					<DialogDescription className="wrap-anywhere">
						Add prepaid credits to {target?.org.name}. Writes an append-only grant entry.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault()
						if (canSubmit) onSubmit()
					}}
				>
					<Field data-invalid={Boolean(preview.error)}>
						<FieldLabel htmlFor="grant-amount">Amount (USD)</FieldLabel>
						<Input
							id="grant-amount"
							inputMode="decimal"
							value={amount}
							aria-invalid={Boolean(preview.error)}
							aria-describedby={
								preview.error ? 'grant-amount-error grant-amount-desc' : 'grant-amount-desc'
							}
							onChange={(e) => onAmountChange(e.target.value)}
							placeholder="10.00"
							required
						/>
						{preview.error ? (
							<FieldError id="grant-amount-error">{preview.error}</FieldError>
						) : preview.resultingBalanceText ? (
							<p className="font-medium text-emerald-700 text-xs tabular-nums dark:text-emerald-400">
								Balance: {preview.resultingBalanceText}
							</p>
						) : null}
						<FieldDescription id="grant-amount-desc">
							Up to 6 decimal places. Idempotency ref is fixed.
						</FieldDescription>
					</Field>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={!canSubmit}>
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
	const preview = useMemo(
		() => evaluateCapsMarkupPreview({ rawCapUsd: capUsd, rawMarkupBps: markupBps }),
		[capUsd, markupBps],
	)
	const canSubmit =
		!pending &&
		preview.capError === null &&
		preview.markupError === null &&
		preview.markupMultiplierText !== null

	return (
		<Dialog open={target !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Caps &amp; markup</DialogTitle>
					<DialogDescription className="wrap-anywhere">
						Configure daily spend limit and markup for {target?.name}.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault()
						if (canSubmit) onSubmit()
					}}
				>
					<Field data-invalid={Boolean(preview.capError)}>
						<FieldLabel htmlFor="daily-cap-usd">Daily cap (USD)</FieldLabel>
						<Input
							id="daily-cap-usd"
							inputMode="decimal"
							value={capUsd}
							aria-invalid={Boolean(preview.capError)}
							aria-describedby={
								preview.capError ? 'daily-cap-usd-error daily-cap-usd-desc' : 'daily-cap-usd-desc'
							}
							onChange={(e) => onCapUsdChange(e.target.value)}
							placeholder="Leave empty for no cap"
						/>
						{preview.capError && (
							<FieldError id="daily-cap-usd-error">{preview.capError}</FieldError>
						)}
						<FieldDescription id="daily-cap-usd-desc">
							Org-wide daily spend cap in USD. Resets at midnight in the organization&apos;s
							timezone.
						</FieldDescription>
					</Field>
					<Field data-invalid={Boolean(preview.markupError)}>
						<FieldLabel htmlFor="markup-bps">Markup (basis points)</FieldLabel>
						<Input
							id="markup-bps"
							inputMode="numeric"
							value={markupBps}
							aria-invalid={Boolean(preview.markupError)}
							aria-describedby={
								preview.markupError ? 'markup-bps-error markup-bps-desc' : 'markup-bps-desc'
							}
							onChange={(e) => onMarkupBpsChange(e.target.value)}
							required
						/>
						{preview.markupError ? (
							<FieldError id="markup-bps-error">{preview.markupError}</FieldError>
						) : preview.markupMultiplierText ? (
							<p className="font-medium text-foreground text-xs tabular-nums">
								Effective rate: {preview.markupMultiplierText}
							</p>
						) : null}
						<FieldDescription id="markup-bps-desc">
							10000 = 1.00× (cost), 12500 = 1.25×.
						</FieldDescription>
					</Field>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={!canSubmit}>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}
