import { formatMicroUsd, type HareMode } from '@hare/kit/browser'
import { Badge } from '@/components/ui/badge'
import {
	Card,
	CardAction,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { CapReset } from '@/components/local-time'

export interface SectionCardsProps {
	mode: HareMode
	balanceMicroUsd: number
	status: 'active' | 'suspended'
	todayOrgSpendMicroUsd: number
	dailyCapMicroUsd: number | null
	timeZone: string
	agentsCount: number
	activeAgentsCount: number
	turnsToday: number
}

export function SectionCards({
	mode,
	balanceMicroUsd,
	status,
	todayOrgSpendMicroUsd,
	dailyCapMicroUsd,
	timeZone,
	agentsCount,
	activeAgentsCount,
	turnsToday,
}: SectionCardsProps) {
	const capLabel =
		dailyCapMicroUsd !== null ? `of ${formatMicroUsd(dailyCapMicroUsd)} cap` : 'No daily cap'
	const capPct =
		dailyCapMicroUsd && dailyCapMicroUsd > 0
			? Math.min(100, Math.round((todayOrgSpendMicroUsd / dailyCapMicroUsd) * 100))
			: null

	return (
		<div className="grid grid-cols-1 gap-4 px-4 *:data-[slot=card]:bg-gradient-to-t *:data-[slot=card]:from-primary/5 *:data-[slot=card]:to-card *:data-[slot=card]:shadow-xs lg:px-6 @xl/main:grid-cols-2 @5xl/main:grid-cols-4 dark:*:data-[slot=card]:bg-card">
			<Card className="@container/card">
				<CardHeader>
					<CardDescription>{mode === 'self' ? 'Billing mode' : 'Balance'}</CardDescription>
					<CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
						{mode === 'self' ? 'Self-hosted' : formatMicroUsd(balanceMicroUsd)}
					</CardTitle>
					<CardAction>
						<Badge variant={status === 'active' ? 'outline' : 'destructive'}>
							{status === 'active' ? 'Active' : 'Suspended'}
						</Badge>
					</CardAction>
				</CardHeader>
				<CardFooter className="flex-col items-start gap-1.5 text-sm">
					{mode === 'self' ? (
						<>
							<div className="line-clamp-1 font-medium">
								Self-hosted: no credit balance required
							</div>
							<div className="text-muted-foreground">Usage is still metered for history</div>
						</>
					) : (
						<>
							<div className="line-clamp-1 font-medium">Available organization credits</div>
							<div className="text-muted-foreground">Stored in integer micro-USD</div>
						</>
					)}
				</CardFooter>
			</Card>
			<Card className="@container/card">
				<CardHeader>
					<CardDescription>Today&apos;s spend</CardDescription>
					<CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
						{formatMicroUsd(todayOrgSpendMicroUsd)}
					</CardTitle>
					<CardAction>
						<Badge variant="outline">{capPct !== null ? `${capPct}%` : 'Uncapped'}</Badge>
					</CardAction>
				</CardHeader>
				<CardFooter className="flex-col items-start gap-1.5 text-sm">
					<div className="line-clamp-1 font-medium">{capLabel}</div>
					<div className="text-muted-foreground">
						<CapReset timeZone={timeZone} />
					</div>
				</CardFooter>
			</Card>
			<Card className="@container/card">
				<CardHeader>
					<CardDescription>Agents</CardDescription>
					<CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
						{agentsCount.toLocaleString('en-US')}
					</CardTitle>
					<CardAction>
						<Badge variant="outline">{activeAgentsCount} active</Badge>
					</CardAction>
				</CardHeader>
				<CardFooter className="flex-col items-start gap-1.5 text-sm">
					<div className="line-clamp-1 font-medium">
						{agentsCount === 1 ? '1 agent configured' : `${agentsCount} agents configured`}
					</div>
					<div className="text-muted-foreground">Across this organization</div>
				</CardFooter>
			</Card>
			<Card className="@container/card">
				<CardHeader>
					<CardDescription>Turns today</CardDescription>
					<CardTitle className="text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
						{turnsToday.toLocaleString('en-US')}
					</CardTitle>
					<CardAction>
						<Badge variant="outline" className="max-w-full truncate">
							{timeZone}
						</Badge>
					</CardAction>
				</CardHeader>
				<CardFooter className="flex-col items-start gap-1.5 text-sm">
					<div className="line-clamp-1 font-medium">Distinct billed turns</div>
					<div className="text-muted-foreground">Charge entries since midnight {timeZone}</div>
				</CardFooter>
			</Card>
		</div>
	)
}
