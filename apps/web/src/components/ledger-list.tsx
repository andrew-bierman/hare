// The usage ledger on a phone: one row per entry with the amount beside what it paid for. The full table is
// nine columns wide, which hides the amount off-screen.
import { formatMicroUsd, microUsdToUsd } from '@hare/kit/browser'
import { memo } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { Item, ItemContent, ItemGroup } from '@/components/ui/item'
import { credentialLabel, ledgerEntryLabel } from '@/lib/ledger-labels'

export interface LedgerRow {
	id: string
	kind: 'grant' | 'charge' | 'adjust'
	microUsd: number
	baseMicroUsd: number | null
	ref: string
	agentId: string | null
	agentName: string | null
	turnId: string | null
	step: number | null
	meter: string | null
	model: string | null
	fallback: boolean
	credential: string | null
	costSource: string | null
	adjusts: string | null
	at: number
}

export function Money({ microUsd }: { microUsd: number | null }) {
	if (microUsd === null) {
		return (
			<span className="text-muted-foreground" aria-label="Not applicable">
				—
			</span>
		)
	}
	return (
		<span
			title={`${microUsdToUsd(microUsd)} USD (${microUsd.toLocaleString('en-US')} µ$)`}
			aria-label={`${microUsdToUsd(microUsd)} USD`}
		>
			{formatMicroUsd(microUsd)} USD
		</span>
	)
}

const LedgerRowItem = memo(function LedgerRowItem({
	row,
	mode,
}: {
	row: LedgerRow
	mode: string | undefined
}) {
	const credential = credentialLabel({ credential: row.credential, mode })
	const isPositiveGrant = row.kind === 'grant' && row.microUsd > 0
	return (
		<Item variant="outline" size="sm">
			<ItemContent className="min-w-0">
				<div className="flex items-baseline justify-between gap-2 text-sm font-medium">
					<span className="min-w-0 truncate">{ledgerEntryLabel(row)}</span>
					<span
						className={
							isPositiveGrant
								? 'shrink-0 text-emerald-700 tabular-nums dark:text-emerald-400'
								: 'shrink-0 tabular-nums'
						}
					>
						<Money microUsd={row.microUsd} />
					</span>
				</div>
				<div className="flex flex-col gap-0.5 break-words text-xs text-muted-foreground">
					<span>
						<LocalDateTime value={row.at} />
						{row.agentName ? ` · ${row.agentName}` : null}
					</span>
					{row.model ? (
						<span className="break-all font-mono">
							{row.model}
							{row.fallback ? ' (fallback)' : null}
						</span>
					) : null}
					{credential ? <span>Paid with {credential}</span> : null}
				</div>
			</ItemContent>
		</Item>
	)
})

export const LedgerList = memo(function LedgerList({
	rows,
	mode,
}: {
	rows: LedgerRow[]
	mode: string | undefined
}) {
	return (
		<ItemGroup className="gap-2">
			{rows.map((row) => (
				<LedgerRowItem key={row.id} row={row} mode={mode} />
			))}
		</ItemGroup>
	)
})
