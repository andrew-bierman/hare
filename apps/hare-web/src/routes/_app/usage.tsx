import { formatMicroUsd, microUsdToUsd } from '@hare/kit/browser'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Skeleton } from '@/components/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { ledgerEntriesQuery, usageSummaryQuery } from '@/lib/usage'

export const Route = createFileRoute('/_app/usage')({ component: UsagePage })

const PAGE_SIZE = 25

interface LedgerRow {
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

function Money({ microUsd }: { microUsd: number | null }) {
	if (microUsd === null) return <span className="text-muted-foreground">—</span>
	return (
		<span title={`${microUsdToUsd(microUsd)} USD (${microUsd.toLocaleString('en-US')} µ$)`}>
			{formatMicroUsd(microUsd)} USD
		</span>
	)
}

function UsagePage() {
	const [page, setPage] = useState(0)
	const summary = useQuery(usageSummaryQuery)
	const ledger = useQuery(ledgerEntriesQuery({ page, pageSize: PAGE_SIZE }))

	const columns = useMemo<ColumnDef<LedgerRow>[]>(
		() => [
			{
				accessorKey: 'at',
				header: 'Time',
				cell: ({ row }) => new Date(row.original.at).toLocaleString(),
			},
			{
				accessorKey: 'agentName',
				header: 'Agent',
				cell: ({ row }) =>
					row.original.agentName ?? <span className="text-muted-foreground">—</span>,
			},
			{
				accessorKey: 'meter',
				header: 'Meter',
				cell: ({ row }) =>
					row.original.meter ? (
						<Badge variant="outline">{row.original.meter}</Badge>
					) : (
						<Badge variant="secondary">{row.original.kind}</Badge>
					),
			},
			{
				accessorKey: 'model',
				header: 'Model',
				cell: ({ row }) =>
					row.original.model ? (
						<span className="font-mono text-xs">{row.original.model}</span>
					) : (
						<span className="text-muted-foreground">—</span>
					),
			},
			{
				accessorKey: 'fallback',
				header: 'Fallback',
				cell: ({ row }) =>
					row.original.fallback ? (
						<Badge variant="secondary">Yes</Badge>
					) : (
						<span className="text-muted-foreground">No</span>
					),
			},
			{
				accessorKey: 'baseMicroUsd',
				header: 'Base cost (USD)',
				cell: ({ row }) => <Money microUsd={row.original.baseMicroUsd} />,
			},
			{
				accessorKey: 'microUsd',
				header: 'Charged (USD)',
				cell: ({ row }) => {
					const val = row.original.microUsd
					// Ledger stores charges negative and grants positive; show signed amount with unit.
					return <Money microUsd={val} />
				},
			},
			{
				accessorKey: 'credential',
				header: 'Credential',
				cell: ({ row }) =>
					row.original.credential ? (
						<Badge variant="outline">{row.original.credential}</Badge>
					) : (
						<span className="text-muted-foreground">—</span>
					),
			},
			{
				accessorKey: 'costSource',
				header: 'Cost source',
				cell: ({ row }) =>
					row.original.costSource ?? <span className="text-muted-foreground">—</span>,
			},
		],
		[],
	)

	const total = ledger.data?.total ?? 0
	const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))

	const table = useReactTable({
		data: ledger.data?.items ?? [],
		columns,
		getCoreRowModel: getCoreRowModel(),
		manualPagination: true,
		pageCount,
		state: { pagination: { pageIndex: page, pageSize: PAGE_SIZE } },
	})

	return (
		<>
			<SiteHeader title="Usage" />
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				{summary.isPending ? (
					<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
						{[0, 1, 2].map((i) => (
							<Skeleton key={i} className="h-28 w-full" />
						))}
					</div>
				) : summary.isError ? (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>Could not load usage summary</EmptyTitle>
							<EmptyDescription>{summary.error.message}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<>
						<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
							<Card>
								<CardHeader>
									<CardDescription>Balance (USD)</CardDescription>
									<CardTitle className="text-2xl tabular-nums">
										<Money microUsd={summary.data.balanceMicroUsd} />
									</CardTitle>
								</CardHeader>
								<CardContent className="flex flex-wrap gap-2">
									<Badge variant={summary.data.status === 'active' ? 'secondary' : 'destructive'}>
										{summary.data.status === 'active' ? 'Active' : 'Suspended'}
									</Badge>
									{summary.data.voiceEnabled ? (
										<Badge variant="outline">Voice enabled</Badge>
									) : (
										<Badge variant="secondary">Voice disabled by admin</Badge>
									)}
								</CardContent>
							</Card>

							<Card>
								<CardHeader>
									<CardDescription>Today&apos;s org spend (UTC, USD)</CardDescription>
									<CardTitle className="text-2xl tabular-nums">
										<Money microUsd={summary.data.todayOrgSpendMicroUsd} />
									</CardTitle>
								</CardHeader>
								<CardContent className="text-muted-foreground text-xs">
									{summary.data.dailyCapMicroUsd !== null ? (
										<>
											Daily cap: <Money microUsd={summary.data.dailyCapMicroUsd} />
										</>
									) : (
										'No org daily cap'
									)}
								</CardContent>
							</Card>

							<Card>
								<CardHeader>
									<CardDescription>Agents active today (UTC)</CardDescription>
									<CardTitle className="text-2xl tabular-nums">
										{summary.data.todayByAgent.length}
									</CardTitle>
								</CardHeader>
								<CardContent className="text-muted-foreground text-xs">
									Since {new Date(summary.data.todayStartMs).toISOString().slice(0, 16)}Z
								</CardContent>
							</Card>
						</div>

						<Card>
							<CardHeader>
								<CardTitle>Today&apos;s spend by agent</CardTitle>
								<CardDescription>Charges recorded since 00:00 UTC in USD.</CardDescription>
							</CardHeader>
							<CardContent>
								{summary.data.todayByAgent.length === 0 ? (
									<p className="text-sm text-muted-foreground">No spend recorded today.</p>
								) : (
									<Table>
										<TableHeader>
											<TableRow>
												<TableHead>Agent</TableHead>
												<TableHead className="text-right">Spend (USD)</TableHead>
											</TableRow>
										</TableHeader>
										<TableBody>
											{summary.data.todayByAgent.map((row) => (
												<TableRow key={row.agentId}>
													<TableCell>{row.agentName}</TableCell>
													<TableCell className="text-right tabular-nums">
														<Money microUsd={row.spendMicroUsd} />
													</TableCell>
												</TableRow>
											))}
										</TableBody>
									</Table>
								)}
							</CardContent>
						</Card>
					</>
				)}

				<Card>
					<CardHeader>
						<CardTitle>Ledger entries</CardTitle>
						<CardDescription>
							Append-only journal for this organization. Grants are positive; charges are negative.
							All amounts in USD (stored as integer micro-USD).
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-col gap-4">
						{ledger.isPending ? (
							<div className="flex flex-col gap-2">
								{[0, 1, 2, 3].map((i) => (
									<Skeleton key={i} className="h-10 w-full" />
								))}
							</div>
						) : ledger.isError ? (
							<Empty>
								<EmptyHeader>
									<EmptyTitle>Could not load ledger entries</EmptyTitle>
									<EmptyDescription>{ledger.error.message}</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : ledger.data.items.length === 0 ? (
							<p className="text-sm text-muted-foreground">No ledger entries yet.</p>
						) : (
							<>
								<Table>
									<TableHeader>
										{table.getHeaderGroups().map((headerGroup) => (
											<TableRow key={headerGroup.id}>
												{headerGroup.headers.map((header) => (
													<TableHead key={header.id}>
														{header.isPlaceholder
															? null
															: flexRender(header.column.columnDef.header, header.getContext())}
													</TableHead>
												))}
											</TableRow>
										))}
									</TableHeader>
									<TableBody>
										{table.getRowModel().rows.map((row) => (
											<TableRow key={row.id}>
												{row.getVisibleCells().map((cell) => (
													<TableCell key={cell.id}>
														{flexRender(cell.column.columnDef.cell, cell.getContext())}
													</TableCell>
												))}
											</TableRow>
										))}
									</TableBody>
								</Table>

								<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
									<p className="text-xs text-muted-foreground">
										Page {page + 1} of {pageCount} ({total} total)
									</p>
									<div className="flex items-center gap-2">
										<Button
											variant="outline"
											size="sm"
											disabled={page === 0 || ledger.isFetching}
											onClick={() => setPage((p) => Math.max(0, p - 1))}
										>
											<ChevronLeftIcon />
											Previous
										</Button>
										<Button
											variant="outline"
											size="sm"
											disabled={page + 1 >= pageCount || ledger.isFetching}
											onClick={() => setPage((p) => p + 1)}
										>
											Next
											<ChevronRightIcon />
										</Button>
									</div>
								</div>
							</>
						)}
					</CardContent>
				</Card>
			</div>
		</>
	)
}
