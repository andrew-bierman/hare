import type { useQuery } from '@tanstack/react-query'
import { LocalDateTime } from '@/components/local-time'
import { LoadError } from '@/components/load-error'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import type { adminReconcileRunsQuery } from '@/lib/admin'
import { AdminMoney } from './admin-types'

export function AdminReconcileRunsCard({
	reconciles,
}: {
	reconciles: ReturnType<
		typeof useQuery<Awaited<ReturnType<NonNullable<typeof adminReconcileRunsQuery.queryFn>>>>
	>
}) {
	const hasGateway = reconciles.data?.some((run) => run.gatewayChecked) ?? false
	return (
		<Card>
			<CardHeader>
				<CardTitle>Recent reconcile runs</CardTitle>
				<CardDescription>
					Hourly balance invariant and AI Gateway cost checks (all amounts in USD).
				</CardDescription>
			</CardHeader>
			<CardContent>
				{reconciles.isPending ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
					</div>
				) : reconciles.isError ? (
					<LoadError title="Could not load reconcile runs" query={reconciles} />
				) : reconciles.data.length === 0 ? (
					<p className="text-sm text-muted-foreground">No reconcile runs recorded yet.</p>
				) : (
					<>
						{hasGateway ? null : (
							<p className="mb-3 text-xs text-muted-foreground">
								AI Gateway cost checks are skipped until{' '}
								<code className="font-mono">AI_GATEWAY_ID</code>,{' '}
								<code className="font-mono">CF_ACCOUNT_ID</code>, and{' '}
								<code className="font-mono">CF_ANALYTICS_TOKEN</code> are set on{' '}
								<code className="font-mono">hare-agents</code>.
							</p>
						)}
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Recorded</TableHead>
									<TableHead>Organization</TableHead>
									<TableHead>Window</TableHead>
									<TableHead className="text-right">Ledger base (USD)</TableHead>
									{hasGateway ? <TableHead className="text-right">Gateway (USD)</TableHead> : null}
									<TableHead className="text-right">Balance drift (USD)</TableHead>
									<TableHead>Status</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{reconciles.data.map((run) => (
									<TableRow key={run.id}>
										<TableCell>
											<LocalDateTime value={run.at} />
										</TableCell>
										<TableCell>{run.organizationName}</TableCell>
										<TableCell className="text-xs text-muted-foreground">
											{new Date(run.windowStart).toISOString().slice(0, 16)}Z →{' '}
											{new Date(run.windowEnd).toISOString().slice(0, 16)}Z
										</TableCell>
										<TableCell className="text-right tabular-nums">
											<AdminMoney microUsd={run.ledgerBaseMicroUsd} />
										</TableCell>
										{hasGateway ? (
											<TableCell className="text-right tabular-nums">
												{run.gatewayChecked ? (
													<AdminMoney microUsd={run.gatewayMicroUsd} />
												) : (
													<span className="text-muted-foreground">Unchecked</span>
												)}
											</TableCell>
										) : null}
										<TableCell className="text-right tabular-nums">
											<AdminMoney microUsd={run.balanceDriftMicroUsd} />
										</TableCell>
										<TableCell>
											<Badge variant={run.status === 'ok' ? 'secondary' : 'destructive'}>
												{run.status}
											</Badge>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</>
				)}
			</CardContent>
		</Card>
	)
}
