import { formatMicroUsd } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ByokKeysCard } from '@/components/byok-keys'
import { byokCredentialCount, isByokLedgerEntry } from '@/lib/byok-keys-ui'
import { DailyBarChart } from '@/components/daily-bar-chart'
import { type LedgerRow, LedgerList, Money } from '@/components/ledger-list'
import { CapReset, LocalDateTime } from '@/components/local-time'
import { PushNotificationsCard } from '@/components/push-notifications'
import { LoadError } from '@/components/load-error'
import { SiteHeader } from '@/components/site-header'
import { TimeZoneCombobox } from '@/components/timezone-combobox'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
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
import {
	dailySpendQuery,
	ledgerEntriesQuery,
	saveOrgTimezoneRequest,
	usageSummaryQuery,
} from '@/lib/usage'

export const Route = createFileRoute('/_app/usage')({ component: UsagePage })

const PAGE_SIZE = 25

type UsageSummaryData = Awaited<
	ReturnType<NonNullable<ReturnType<typeof usageSummaryQuery>['queryFn']>>
>
type DailySpendData = Awaited<
	ReturnType<NonNullable<ReturnType<typeof dailySpendQuery>['queryFn']>>
>
type LedgerEntriesData = Awaited<
	ReturnType<NonNullable<ReturnType<typeof ledgerEntriesQuery>['queryFn']>>
>

function UsageSummaryCards({
	summary,
	updatingTimezone,
	onChangeTimezone,
}: {
	summary: UsageSummaryData
	updatingTimezone: boolean
	onChangeTimezone: (tz: string) => void
}) {
	return (
		<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
			<Card>
				<CardHeader>
					<CardDescription>
						{summary.mode === 'self' ? 'Billing mode' : 'Balance (USD)'}
					</CardDescription>
					<CardTitle className="text-2xl tabular-nums">
						{summary.mode === 'self' ? 'Self-hosted' : <Money microUsd={summary.balanceMicroUsd} />}
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-2">
					{summary.mode === 'self' ? (
						<p className="text-muted-foreground text-xs">
							Self-hosted: no credit balance required. Usage is still recorded below.
						</p>
					) : null}
					<div className="flex flex-wrap gap-2">
						<Badge variant={summary.status === 'active' ? 'secondary' : 'destructive'}>
							{summary.status === 'active' ? 'Active' : 'Suspended'}
						</Badge>
						{summary.voiceEnabled ? (
							<Badge variant="outline">Voice enabled</Badge>
						) : (
							<Badge variant="secondary">Voice disabled by admin</Badge>
						)}
					</div>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardDescription>Today&apos;s org spend ({summary.timezone}, USD)</CardDescription>
					<CardTitle className="text-2xl tabular-nums">
						<Money microUsd={summary.todayOrgSpendMicroUsd} />
					</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-1 text-muted-foreground text-xs">
					{summary.dailyCapMicroUsd !== null ? (
						<span>
							Daily cap: <Money microUsd={summary.dailyCapMicroUsd} />
						</span>
					) : (
						<span>No org daily cap</span>
					)}
					<span>
						<CapReset timeZone={summary.timezone} />
					</span>
				</CardContent>
			</Card>

			<Card>
				<CardHeader>
					<CardDescription>Agents active today ({summary.timezone})</CardDescription>
					<CardTitle className="text-2xl tabular-nums">{summary.todayByAgent.length}</CardTitle>
				</CardHeader>
				<CardContent className="flex flex-col gap-2 text-muted-foreground text-xs">
					<span>
						Since{' '}
						<LocalDateTime
							value={summary.todayStartMs}
							options={{
								timeZone: summary.timezone,
								dateStyle: 'short',
								timeStyle: 'short',
							}}
						/>{' '}
						({summary.timezone})
					</span>
					<div className="flex flex-col gap-1 pt-1">
						<Label htmlFor="org-timezone" className="text-xs text-foreground">
							Spend-day timezone
						</Label>
						{summary.canManageTimezone ? (
							<TimeZoneCombobox
								id="org-timezone"
								value={summary.timezone}
								disabled={updatingTimezone}
								onChange={onChangeTimezone}
							/>
						) : (
							<span className="text-foreground">{summary.timezone}</span>
						)}
					</div>
				</CardContent>
			</Card>
		</div>
	)
}

function UsageSummarySection({
	summary,
	daily,
	updatingTimezone,
	onChangeTimezone,
}: {
	summary: ReturnType<typeof useQuery<UsageSummaryData>>
	daily: DailySpendData | undefined
	updatingTimezone: boolean
	onChangeTimezone: (tz: string) => void
}) {
	if (summary.isPending) {
		return (
			<div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
				<Skeleton className="h-28 w-full" />
				<Skeleton className="h-28 w-full" />
				<Skeleton className="h-28 w-full" />
			</div>
		)
	}
	if (summary.isError) {
		return <LoadError title="Could not load usage summary" query={summary} />
	}
	return (
		<>
			<UsageSummaryCards
				summary={summary.data}
				updatingTimezone={updatingTimezone}
				onChangeTimezone={onChangeTimezone}
			/>
			{daily?.days.some((day) => day.spendMicroUsd > 0) ? (
				<DailyBarChart
					title="Daily spend"
					description={`Last ${daily.days.length} days (${daily.timeZone}, USD)`}
					valueName="Spend"
					data={daily.days.map((day) => ({
						date: day.date,
						value: day.spendMicroUsd,
						label: formatMicroUsd(day.spendMicroUsd),
					}))}
					formatTick={formatMicroUsd}
				/>
			) : null}
			<Card>
				<CardHeader>
					<CardTitle>Today&apos;s spend by agent</CardTitle>
					<CardDescription>
						Charges recorded since midnight in {summary.data.timezone} (USD).
					</CardDescription>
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
	)
}

function buildLedgerColumns(mode: UsageSummaryData['mode'] | undefined): ColumnDef<LedgerRow>[] {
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

function UsageLedgerCard({
	ledger,
	mode,
	page,
	onPageChange,
}: {
	ledger: ReturnType<typeof useQuery<LedgerEntriesData>>
	mode: UsageSummaryData['mode'] | undefined
	page: number
	onPageChange: (updater: (prev: number) => number) => void
}) {
	const columns = useMemo(() => buildLedgerColumns(mode), [mode])
	const total = ledger.data?.total ?? 0
	const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
	const ledgerItems = useMemo(() => ledger.data?.items ?? [], [ledger.data?.items])
	const table = useReactTable({
		data: ledgerItems,
		columns,
		getCoreRowModel: getCoreRowModel(),
		manualPagination: true,
		pageCount,
		state: { pagination: { pageIndex: page, pageSize: PAGE_SIZE } },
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
						<div className="md:hidden">
							<LedgerList rows={ledger.data.items} mode={mode} />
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

function UsagePage() {
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const [page, setPage] = useState(0)
	const queryClient = useQueryClient()
	const summary = useQuery(usageSummaryQuery(orgId))
	const daily = useQuery(dailySpendQuery(orgId))
	const ledger = useQuery(ledgerEntriesQuery(orgId, { page, pageSize: PAGE_SIZE }))
	const mode = summary.data?.mode
	const updateTimezone = useMutation({
		mutationFn: (timezone: string) => saveOrgTimezoneRequest(orgId, { timezone }),
		onSuccess: async (_, timezone) => {
			await queryClient.invalidateQueries({ queryKey: usageSummaryQuery(orgId).queryKey })
			toast.success(`Spend-day timezone set to ${timezone}`)
		},
		onError: (error) => toast.error(error.message),
	})

	return (
		<>
			<SiteHeader title="Usage" />
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<UsageSummarySection
					summary={summary}
					daily={daily.data}
					updatingTimezone={updateTimezone.isPending}
					onChangeTimezone={(tz) => {
						if (tz !== summary.data?.timezone) updateTimezone.mutate(tz)
					}}
				/>

				{orgId ? <ByokKeysCard orgId={orgId} /> : null}
				{ledger.data && ledger.data.items.some(isByokLedgerEntry) ? (
					<Card>
						<CardHeader>
							<CardDescription>Usage on your own keys (this page)</CardDescription>
							<CardTitle className="text-2xl tabular-nums">
								{byokCredentialCount(ledger.data.items)}
							</CardTitle>
						</CardHeader>
						<CardContent className="text-muted-foreground text-xs">
							<span>
								Model steps that ran on your own provider keys or gateways. Hare does not bill
								these: your provider does.
							</span>
						</CardContent>
					</Card>
				) : null}

				<PushNotificationsCard />

				<UsageLedgerCard ledger={ledger} mode={mode} page={page} onPageChange={setPage} />
			</div>
		</>
	)
}
