import type { useQuery } from '@tanstack/react-query'
import { memo, useMemo, useState } from 'react'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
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
import {
	filterReconcileRuns,
	type ReconcileStatusFilter,
	summarizeReconcileRuns,
} from '@/lib/ops-triage-ux'
import { AdminMoney } from './admin-types'

export const AdminReconcileRunsCard = memo(function AdminReconcileRunsCard({
	reconciles,
}: {
	reconciles: ReturnType<
		typeof useQuery<Awaited<ReturnType<NonNullable<typeof adminReconcileRunsQuery.queryFn>>>>
	>
}) {
	const [statusFilter, setStatusFilter] = useState<ReconcileStatusFilter>('all')
	const runs = useMemo(() => reconciles.data ?? [], [reconciles.data])
	const hasGateway = useMemo(() => runs.some((run) => run.gatewayChecked), [runs])
	const summary = useMemo(() => summarizeReconcileRuns(runs), [runs])
	const visibleRuns = useMemo(
		() => filterReconcileRuns(runs, summary.issues > 0 ? statusFilter : 'all'),
		[runs, summary.issues, statusFilter],
	)

	return (
		<Card>
			<CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
				<div className="space-y-1">
					<CardTitle>Recent reconcile runs</CardTitle>
					<CardDescription>
						Hourly balance invariant and AI Gateway cost checks (all amounts in USD).
					</CardDescription>
				</div>
				{!reconciles.isPending && !reconciles.isError && summary.total > 0 && (
					<div className="flex flex-wrap items-center gap-1.5 text-xs">
						<Badge variant="secondary" className="tabular-nums">
							{summary.ok}/{summary.total} ok
						</Badge>
						{summary.issues > 0 && (
							<Badge variant="destructive" className="tabular-nums">
								{summary.issues} {summary.issues === 1 ? 'issue' : 'issues'}
							</Badge>
						)}
						{summary.issues > 0 && (
							<div
								className="inline-flex items-center gap-1"
								role="group"
								aria-label="Filter reconcile runs"
							>
								<Button
									type="button"
									size="xs"
									variant={statusFilter === 'all' ? 'secondary' : 'outline'}
									aria-pressed={statusFilter === 'all'}
									onClick={() => setStatusFilter('all')}
								>
									All ({summary.total})
								</Button>
								<Button
									type="button"
									size="xs"
									variant={statusFilter === 'issues' ? 'secondary' : 'outline'}
									aria-pressed={statusFilter === 'issues'}
									onClick={() => setStatusFilter('issues')}
								>
									Issues ({summary.issues})
								</Button>
							</div>
						)}
					</div>
				)}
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
				) : runs.length === 0 ? (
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
								{visibleRuns.map((run) => (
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
})
