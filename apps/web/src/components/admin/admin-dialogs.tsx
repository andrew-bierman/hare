import { memo, useMemo } from 'react'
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
import {
	evaluateCapsMarkupPreview,
	evaluateGrantPreview,
	GRANT_AMOUNT_PRESETS,
	MARKUP_BPS_PRESETS,
} from '@/lib/admin-dialogs-ux'
import type { AdminOrg } from './admin-types'

export const GrantCreditsDialog = memo(function GrantCreditsDialog({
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
	const trimmedAmount = amount.trim()
	const canSubmit = !pending && preview.error === null && preview.deltaMicroUsd !== null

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
						if (canSubmit) onSubmit()
					}}
				>
					<Field data-invalid={Boolean(preview.error)}>
						<FieldLabel htmlFor="grant-amount">Amount (USD)</FieldLabel>
						<div
							className="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label="Quick grant amounts"
						>
							{GRANT_AMOUNT_PRESETS.map((preset) => {
								const active = trimmedAmount === preset
								return (
									<Button
										key={preset}
										type="button"
										size="xs"
										variant={active ? 'secondary' : 'outline'}
										aria-pressed={active}
										disabled={pending}
										onClick={() => onAmountChange(preset)}
									>
										${preset.replace(/\.00$/, '')}
									</Button>
								)
							})}
						</div>
						<Input
							id="grant-amount"
							inputMode="decimal"
							value={amount}
							aria-invalid={Boolean(preview.error)}
							onChange={(e) => onAmountChange(e.target.value)}
							placeholder="10.00"
							required
						/>
						{preview.error ? (
							<FieldError>{preview.error}</FieldError>
						) : preview.resultingBalanceText ? (
							<p
								role="status"
								className="font-medium text-emerald-700 text-xs tabular-nums dark:text-emerald-400"
							>
								Balance: {preview.resultingBalanceText}
							</p>
						) : null}
						<FieldDescription>Up to 6 decimal places. Idempotency ref is fixed.</FieldDescription>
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
})

export const CapsMarkupDialog = memo(function CapsMarkupDialog({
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
	const trimmedBps = markupBps.trim()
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
					<DialogDescription>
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
							onChange={(e) => onCapUsdChange(e.target.value)}
							placeholder="Leave empty for no cap"
						/>
						{preview.capError && <FieldError>{preview.capError}</FieldError>}
						<FieldDescription>
							Org-wide daily spend cap in USD. Resets at midnight in the organization&apos;s
							timezone.
						</FieldDescription>
					</Field>
					<Field data-invalid={Boolean(preview.markupError)}>
						<FieldLabel htmlFor="markup-bps">Markup (basis points)</FieldLabel>
						<div
							className="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label="Markup presets"
						>
							{MARKUP_BPS_PRESETS.map((preset) => {
								const active = trimmedBps === preset.bps
								return (
									<Button
										key={preset.bps}
										type="button"
										size="xs"
										variant={active ? 'secondary' : 'outline'}
										aria-pressed={active}
										disabled={pending}
										onClick={() => onMarkupBpsChange(preset.bps)}
									>
										{preset.label}
									</Button>
								)
							})}
						</div>
						<Input
							id="markup-bps"
							inputMode="numeric"
							value={markupBps}
							aria-invalid={Boolean(preview.markupError)}
							onChange={(e) => onMarkupBpsChange(e.target.value)}
							required
						/>
						{preview.markupError ? (
							<FieldError>{preview.markupError}</FieldError>
						) : preview.markupMultiplierText ? (
							<p role="status" className="font-medium text-foreground text-xs tabular-nums">
								Effective rate: {preview.markupMultiplierText}
							</p>
						) : null}
						<FieldDescription>10000 = 1.00× (cost), 12500 = 1.25×.</FieldDescription>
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
})
