import { formatMicroUsd, microUsdToUsd } from '@hare/kit/browser'

export interface AdminOrg {
	id: string
	name: string
	slug: string
	createdAt: number
	balanceMicroUsd: number
	dailyCapMicroUsd: number | null
	markupBps: number
	voiceEnabled: boolean
	status: 'active' | 'suspended'
}

export function AdminMoney({ microUsd }: { microUsd: number | null }) {
	if (microUsd === null) return <span className="text-muted-foreground">No cap</span>
	return (
		<span title={`${microUsdToUsd(microUsd)} USD (${microUsd.toLocaleString('en-US')} µ$)`}>
			{formatMicroUsd(microUsd)} USD
		</span>
	)
}

export function formatMarkup(bps: number) {
	return `${(bps / 10_000).toFixed(2)}× (${bps} bps)`
}
