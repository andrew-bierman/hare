import { type useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { ChevronLeftIcon, ChevronRightIcon, SearchIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { type LedgerRow, LedgerList, Money } from '@/components/ledger-list'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { costSourceLabel, credentialLabel, ledgerEntryLabel } from '@/lib/ledger-labels'
import { type ModelLabelMap, modelLabel, useModelLabels } from '@/lib/model-labels'
import { ledgerEntriesQuery, USAGE_LEDGER_PAGE_SIZE } from '@/lib/usage'
import type { UsageSummaryData } from './usage-summary-section'

export type LedgerEntriesData = Awaited<
	ReturnType<NonNullable<ReturnType<typeof ledgerEntriesQuery>['queryFn']>>
>

function buildLedgerColumns(
	mode: UsageSummaryData['mode'] | undefined,
	modelLabels: ModelLabelMap,
): ColumnDef<LedgerRow>[] {
	return [
		{
			accessorKey: 'at',
			header: 'Time',
			cell: ({ row }) => <LocalDateTime value={row.original.at} />,
		},
		{
			accessorKey: 'agentName',
			header: 'Agent',
			cell: ({ row }) => row.original.agentName ?? <span className="text-muted-foreground">—</span>,
		},
		{
			accessorKey: 'meter',
			header: 'Type',
			cell: ({ row }) => (
				<Badge variant={row.original.meter ? 'outline' : 'secondary'}>
					{ledgerEntryLabel(row.original)}
				</Badge>
			),
		},
		{
			accessorKey: 'model',
			header: 'Model',
			cell: ({ row }) => {
				const raw = row.original.model
				if (!raw) return <span className="text-muted-foreground">—</span>
				const label = modelLabel(modelLabels, raw)
				return (
					<div className="flex flex-col" title={raw}>
						<span>{label}</span>
						{label !== raw ? (
							<span className="font-mono text-xs text-muted-foreground">{raw}</span>
						) : null}
					</div>
				)
			},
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
			cell: ({ row }) => <Money microUsd={row.original.microUsd} />,
		},
		{
			accessorKey: 'credential',
			header: 'Paid with',
			cell: ({ row }) => {
				const label = credentialLabel({ credential: row.original.credential, mode })
				return label ? (
					<Badge variant="outline">{label}</Badge>
				) : (
					<span className="text-muted-foreground">—</span>
				)
			},
		},
		{
			accessorKey: 'costSource',
			header: 'Cost source',
			cell: ({ row }) =>
				costSourceLabel(row.original.costSource) ?? (
					<span className="text-muted-foreground">—</span>
				),
		},
	]
}

export function UsageLedgerCard({
	orgId,
	ledger,
	mode,
	page,
	onPageChange,
}: {
	orgId: string
	ledger: ReturnType<typeof useQuery<LedgerEntriesData>>
	mode: UsageSummaryData['mode'] | undefined
	page: number
	onPageChange: (updater: (prev: number) => number) => void
}) {
	const queryClient = useQueryClient()
	const [search, setSearch] = useState('')
	const modelLabels = useModelLabels(orgId)
	const columns = useMemo(() => buildLedgerColumns(mode, modelLabels), [mode, modelLabels])
	const total = ledger.data?.total ?? 0
	const pageCount = Math.max(1, Math.ceil(total / USAGE_LEDGER_PAGE_SIZE))

	// Prefetch next page so Next clicks render immediately from TanStack Query cache.
	useEffect(() => {
		if (!orgId || page + 1 >= pageCount) return
		void queryClient.prefetchQuery(
			ledgerEntriesQuery(orgId, { page: page + 1, pageSize: USAGE_LEDGER_PAGE_SIZE }),
		)
	}, [queryClient, orgId, page, pageCount])

	const filteredItems = useMemo(() => {
		const items = ledger.data?.items ?? []
		const q = search.trim().toLowerCase()
		if (!q) return items
		return items.filter((item) => {
			const agent = item.agentName?.toLowerCase() ?? ''
			const model = item.model?.toLowerCase() ?? ''
			const label = item.model ? modelLabel(modelLabels, item.model).toLowerCase() : ''
			const type = ledgerEntryLabel(item).toLowerCase()
			return agent.includes(q) || model.includes(q) || label.includes(q) || type.includes(q)
		})
	}, [ledger.data?.items, modelLabels, search])

	const table = useReactTable({
		data: filteredItems,
		columns,
		getCoreRowModel: getCoreRowModel(),
		manualPagination: true,
		pageCount,
		state: { pagination: { pageIndex: page, pageSize: USAGE_LEDGER_PAGE_SIZE } },
	})

	return (
		<Card>
			<CardHeader>
				<CardTitle>Ledger entries</CardTitle>
				<CardDescription>
					Every grant and charge for this organization, in USD. Grants are positive; charges are
					negative.
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{ledger.isPending ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
					</div>
				) : ledger.isError ? (
					<LoadError title="Could not load ledger entries" query={ledger} />
				) : ledger.data.items.length === 0 ? (
					<p className="text-sm text-muted-foreground">No ledger entries yet.</p>
				) : (
					<>
						<div className="relative max-w-xs">
							<SearchIcon
								aria-hidden="true"
								className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
							/>
							<Input
								value={search}
								onChange={(e) => setSearch(e.target.value)}
								placeholder="Filter page by agent, model, or type…"
								aria-label="Filter ledger entries on this page"
								className="pl-8"
							/>
						</div>
						{filteredItems.length === 0 ? (
							<p className="text-sm text-muted-foreground">No entries on this page match.</p>
						) : (
							<>
								<div className="md:hidden">
									<LedgerList rows={filteredItems} mode={mode} modelLabels={modelLabels} />
								</div>
								<div className="hidden md:block">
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
								</div>
							</>
						)}

						<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
							<p className="text-xs text-muted-foreground">
								Page {page + 1} of {pageCount} ({total} total)
							</p>
							<div className="flex items-center gap-2">
								<Button
									variant="outline"
									size="sm"
									disabled={page === 0 || ledger.isFetching}
									onClick={() => onPageChange((p) => Math.max(0, p - 1))}
								>
									<ChevronLeftIcon />
									Previous
								</Button>
								<Button
									variant="outline"
									size="sm"
									disabled={page + 1 >= pageCount || ledger.isFetching}
									onClick={() => onPageChange((p) => p + 1)}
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
	)
}
