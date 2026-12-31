import { isMcpScope, MCP_SCOPE_CATALOG } from '@hare/core/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { CheckIcon, CopyIcon, PlugIcon, SearchIcon, Trash2Icon, XIcon } from 'lucide-react'
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { connectedAppsQuery, revokeConnectedAppRequest } from '@/lib/connected-apps-queries'
import {
	type ConnectedAppLike,
	filterConnectedApps,
	summarizeConnectedApps,
} from '@/lib/mcp-management'
import { prefetchOnClient } from '@/lib/route-prefetch'

export const Route = createFileRoute('/_app/connected-apps')({
	head: () => ({ meta: [{ title: 'Connected apps · Hare' }] }),
	loader: ({ context: { queryClient } }) =>
		prefetchOnClient({ queryClient, query: connectedAppsQuery() }),
	component: ConnectedAppsPage,
})

function scopeLabel(scope: string) {
	return isMcpScope(scope) ? MCP_SCOPE_CATALOG[scope].label : scope
}

function scopeDescription(scope: string) {
	return isMcpScope(scope) ? MCP_SCOPE_CATALOG[scope].description : undefined
}

const ConnectedAppRow = memo(function ConnectedAppRow({
	app,
	copied,
	revoking,
	onCopyClientId,
	onRevoke,
}: {
	app: ConnectedAppLike
	copied: boolean
	revoking: boolean
	onCopyClientId: (clientId: string) => void
	onRevoke: (consentId: string) => void
}) {
	return (
		<Item variant="outline" className="flex-wrap">
			<ItemMedia variant="icon">
				<PlugIcon className="size-4" />
			</ItemMedia>
			<ItemContent className="min-w-0">
				<ItemTitle className="w-full flex-wrap gap-2">
					<span className="truncate" title={app.clientName ?? app.clientId}>
						{app.clientName ?? app.clientId}
					</span>
					{app.clientDisabled ? (
						<Badge variant="secondary">Disabled</Badge>
					) : (
						<Badge variant="outline" className="gap-1.5 text-[11px]">
							<span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
							Active
						</Badge>
					)}
				</ItemTitle>
				<div className="space-y-1.5">
					<div className="flex flex-wrap gap-1.5">
						{app.scopes.map((scope) => (
							<Badge key={scope} variant="outline" title={scopeDescription(scope)}>
								{scopeLabel(scope)}
							</Badge>
						))}
					</div>
					<div className="flex flex-wrap items-center gap-x-2 gap-y-1 break-words text-xs text-muted-foreground">
						<span>
							{app.organizationName ? `Organization: ${app.organizationName}` : 'All organizations'}
						</span>
						<span aria-hidden="true">·</span>
						<span>
							Updated <LocalDateTime value={app.updatedAt} />
						</span>
						<span aria-hidden="true">·</span>
						<span className="inline-flex items-center gap-1 font-mono text-[11px]">
							<span className="max-w-44 truncate">{app.clientId}</span>
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								aria-label={`Copy client ID for ${app.clientName ?? app.clientId}`}
								onClick={() => onCopyClientId(app.clientId)}
							>
								{copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
							</Button>
						</span>
					</div>
				</div>
			</ItemContent>
			<ItemActions className="w-full justify-end sm:w-auto sm:justify-start">
				<ConfirmButton
					label="Revoke"
					icon={<Trash2Icon className="mr-1.5 size-3.5" />}
					variant="outline"
					size="sm"
					title={`Revoke access for ${app.clientName ?? app.clientId}?`}
					description="Its tokens stop working right away and it will need to be authorized again to act on your behalf."
					pending={revoking}
					onConfirm={() => onRevoke(app.consentId)}
				/>
			</ItemActions>
		</Item>
	)
})

/** Presentational Connected Apps console, exported so its filtering/summary markup can be tested directly. */
export const ConnectedAppsConsole = memo(function ConnectedAppsConsole({
	apps,
	searchQuery,
	selectedScope,
	selectedStatus = 'all',
	copiedClientId,
	revoking,
	onSearchQueryChange,
	onSelectedScopeChange,
	onSelectedStatusChange,
	onCopyClientId,
	onRevoke,
}: {
	apps: readonly ConnectedAppLike[]
	searchQuery: string
	selectedScope: string | null
	selectedStatus?: 'all' | 'active' | 'disabled'
	copiedClientId: string | null
	revoking: boolean
	onSearchQueryChange: (next: string) => void
	onSelectedScopeChange: (next: string | null) => void
	onSelectedStatusChange?: (next: 'all' | 'active' | 'disabled') => void
	onCopyClientId: (clientId: string) => void
	onRevoke: (consentId: string) => void
}) {
	const summary = useMemo(() => summarizeConnectedApps(apps), [apps])
	const filtered = useMemo(
		() =>
			filterConnectedApps(apps, {
				query: searchQuery,
				scope: selectedScope,
				status: selectedStatus,
				scopeLabel,
			}),
		[apps, searchQuery, selectedScope, selectedStatus],
	)
	const hasActiveFilters = Boolean(searchQuery.trim() || selectedScope || selectedStatus !== 'all')
	const resetFilters = () => {
		onSearchQueryChange('')
		onSelectedScopeChange(null)
		onSelectedStatusChange?.('all')
	}

	if (apps.length === 0) {
		return (
			<Empty>
				<EmptyHeader>
					<EmptyTitle>No connected apps</EmptyTitle>
					<EmptyDescription>
						When you authorize an MCP client, it will appear here so you can review its permissions
						or revoke access.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		)
	}

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs">
				<div className="flex flex-wrap items-center gap-1.5">
					<span className="font-medium text-foreground tabular-nums">
						{summary.total} {summary.total === 1 ? 'connected app' : 'connected apps'}
					</span>
					<Badge variant="secondary" className="gap-1.5 tabular-nums">
						<span className="size-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
						{summary.active} active
					</Badge>
					{summary.disabled > 0 && (
						<Badge variant="outline" className="tabular-nums">
							{summary.disabled} disabled
						</Badge>
					)}
				</div>
				{hasActiveFilters && (
					<span className="text-muted-foreground tabular-nums">
						Showing {filtered.length} of {apps.length}
					</span>
				)}
			</div>

			{(apps.length > 1 || summary.uniqueScopes.length > 1) && (
				<div className="flex flex-col gap-2">
					<div className="flex items-center gap-2">
						<div className="relative flex-1">
							<SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={searchQuery}
								onChange={(e) => onSearchQueryChange(e.target.value)}
								placeholder="Filter by app name, client ID, organization, or permission…"
								className="h-8 pl-8 text-xs"
								aria-label="Filter connected apps"
							/>
						</div>
						{hasActiveFilters && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								className="h-8 px-2 text-xs"
								onClick={resetFilters}
							>
								<XIcon className="mr-1 size-3.5" />
								Reset
							</Button>
						)}
					</div>
					{onSelectedStatusChange && summary.active > 0 && summary.disabled > 0 && (
						<div
							className="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label="Filter connected apps by status"
						>
							{(
								[
									{ value: 'all', label: `All (${summary.total})` },
									{ value: 'active', label: `Active (${summary.active})` },
									{ value: 'disabled', label: `Disabled (${summary.disabled})` },
								] as const
							).map((option) => (
								<Button
									key={option.value}
									type="button"
									size="xs"
									variant={selectedStatus === option.value ? 'secondary' : 'outline'}
									aria-pressed={selectedStatus === option.value}
									onClick={() => onSelectedStatusChange(option.value)}
								>
									{option.label}
								</Button>
							))}
						</div>
					)}
					{summary.uniqueScopes.length > 1 && (
						<div
							className="flex flex-wrap items-center gap-1.5"
							role="group"
							aria-label="Filter connected apps by permission"
						>
							<Button
								type="button"
								size="xs"
								variant={selectedScope === null ? 'secondary' : 'outline'}
								aria-pressed={selectedScope === null}
								onClick={() => onSelectedScopeChange(null)}
							>
								All permissions
							</Button>
							{summary.uniqueScopes.map((scope) => (
								<Button
									key={scope}
									type="button"
									size="xs"
									variant={selectedScope === scope ? 'secondary' : 'outline'}
									aria-pressed={selectedScope === scope}
									onClick={() => onSelectedScopeChange(selectedScope === scope ? null : scope)}
								>
									{scopeLabel(scope)}
								</Button>
							))}
						</div>
					)}
				</div>
			)}

			{filtered.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-4 py-6 text-sm text-muted-foreground">
					<span>No connected apps match your current filter.</span>
					<Button type="button" variant="outline" size="sm" onClick={resetFilters}>
						Clear filters
					</Button>
				</div>
			) : (
				<ItemGroup className="gap-2.5">
					{filtered.map((app) => (
						<ConnectedAppRow
							key={app.consentId}
							app={app}
							copied={copiedClientId === app.clientId}
							revoking={revoking}
							onCopyClientId={onCopyClientId}
							onRevoke={onRevoke}
						/>
					))}
				</ItemGroup>
			)}
		</div>
	)
})

function ConnectedAppsPage() {
	const queryClient = useQueryClient()
	const query = connectedAppsQuery()
	const list = useQuery(query)
	const { data, isPending, isError } = list
	const [searchQuery, setSearchQuery] = useState('')
	const [selectedScope, setSelectedScope] = useState<string | null>(null)
	const [selectedStatus, setSelectedStatus] = useState<'all' | 'active' | 'disabled'>('all')
	const [copiedClientId, setCopiedClientId] = useState<string | null>(null)
	const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

	useEffect(
		() => () => {
			if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
		},
		[],
	)

	const { mutate: revokeConnectedApp, isPending: revoking } = useMutation({
		mutationFn: (consentId: string) => revokeConnectedAppRequest(consentId),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: query.queryKey })
			toast.success('Connected app revoked')
		},
		onError: (err) => {
			toast.error(err instanceof Error ? err.message : 'Failed to revoke connected app')
		},
	})

	const copyClientId = useCallback((clientId: string) => {
		void navigator.clipboard
			.writeText(clientId)
			.then(() => {
				setCopiedClientId(clientId)
				if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current)
				copyTimerRef.current = setTimeout(() => {
					copyTimerRef.current = null
					setCopiedClientId((cur) => (cur === clientId ? null : cur))
				}, 1500)
			})
			.catch(() => {
				toast.error('Could not copy client ID.')
			})
	}, [])

	const handleRevoke = useCallback(
		(consentId: string) => revokeConnectedApp(consentId),
		[revokeConnectedApp],
	)

	return (
		<>
			<SiteHeader title="Connected apps" />
			<div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 md:p-6">
				<div className="space-y-1">
					<h2 className="text-lg font-medium">Connected applications</h2>
					<p className="text-sm text-muted-foreground">
						MCP clients and external apps authorized to act on your behalf. Revoking access
						immediately invalidates their tokens.
					</p>
				</div>

				{isPending ? (
					<div className="space-y-3">
						<Skeleton className="h-20 w-full" />
						<Skeleton className="h-20 w-full" />
					</div>
				) : isError ? (
					<LoadError title="Could not load connected apps" query={list} />
				) : (
					<ConnectedAppsConsole
						apps={data.apps}
						searchQuery={searchQuery}
						selectedScope={selectedScope}
						selectedStatus={selectedStatus}
						copiedClientId={copiedClientId}
						revoking={revoking}
						onSearchQueryChange={setSearchQuery}
						onSelectedScopeChange={setSelectedScope}
						onSelectedStatusChange={setSelectedStatus}
						onCopyClientId={copyClientId}
						onRevoke={handleRevoke}
					/>
				)}
			</div>
		</>
	)
}
