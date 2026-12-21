import { formatMicroUsd } from '@hare/kit/browser'
import { Link } from '@tanstack/react-router'
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { BotIcon } from 'lucide-react'
import * as React from 'react'
import { LocalDateTime } from '@/components/local-time'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'

export interface DashboardAgentRow {
	id: string
	name: string
	modelLabel: string
	todaySpendMicroUsd: number
	lastActivityMs: number | null
}

export function DataTable({
	data,
	canCreate,
	orgId,
}: {
	data: DashboardAgentRow[]
	canCreate: boolean
	orgId: string
}) {
	const columns = React.useMemo<ColumnDef<DashboardAgentRow>[]>(
		() => [
			{
				accessorKey: 'name',
				header: 'Name',
				cell: ({ row }) => (
					<Link
						to="/chat/$agentId"
						params={{ agentId: row.original.id }}
						className="font-medium hover:underline"
					>
						{row.original.name}
					</Link>
				),
			},
			{
				accessorKey: 'modelLabel',
				header: 'Model',
				cell: ({ row }) => <span className="text-muted-foreground">{row.original.modelLabel}</span>,
			},
			{
				accessorKey: 'todaySpendMicroUsd',
				header: () => <div className="text-right">Today&apos;s spend</div>,
				cell: ({ row }) => (
					<div className="text-right tabular-nums">
						{formatMicroUsd(row.original.todaySpendMicroUsd)}
					</div>
				),
			},
			{
				accessorKey: 'lastActivityMs',
				header: () => <div className="text-right">Last activity</div>,
				cell: ({ row }) => (
					<div className="text-right text-muted-foreground tabular-nums">
						{row.original.lastActivityMs ? (
							<LocalDateTime value={row.original.lastActivityMs} />
						) : (
							'—'
						)}
					</div>
				),
			},
		],
		[],
	)

	const table = useReactTable({
		data,
		columns,
		getCoreRowModel: getCoreRowModel(),
	})

	if (data.length === 0) {
		return (
			<div className="px-4 lg:px-6">
				<Empty className="border border-dashed">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<BotIcon />
						</EmptyMedia>
						<EmptyTitle>No agents yet</EmptyTitle>
						<EmptyDescription>
							{canCreate
								? 'Create an agent from a template to start chatting.'
								: 'An owner or admin of this organization can create one.'}
						</EmptyDescription>
					</EmptyHeader>
					{canCreate ? (
						<EmptyContent>
							<NewAgentDialog orgId={orgId} />
						</EmptyContent>
					) : null}
				</Empty>
			</div>
		)
	}

	return (
		<div className="px-4 lg:px-6">
			<Card>
				<CardHeader>
					<CardTitle>Agents</CardTitle>
					<CardDescription>Open an agent to chat or inspect today&apos;s spend.</CardDescription>
				</CardHeader>
				<CardContent>
					<div className="overflow-hidden rounded-lg border">
						<Table>
							<TableHeader className="bg-muted">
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
				</CardContent>
			</Card>
		</div>
	)
}
