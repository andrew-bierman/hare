// Saved BYOK provider key list with health summary strip, status/gateway filter pills, and memoized rows.
import { parseCloudflareGatewayUrl } from '@hare/definition'
import { SearchIcon, XIcon } from 'lucide-react'
import { memo, useMemo, useState } from 'react'
import { ConfirmButton } from '@/components/confirm-button'
import { type FailedQuery, LoadError } from '@/components/load-error'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import type { OrgProviderKeyMetadata } from '@/lib/byok'
import {
	byokDeleteDescription,
	byokKeyStatusLabel,
	type ByokPendingAction,
} from '@/lib/byok-keys-ui'
import { type ByokKeyFilter, filterByokKeys, summarizeByokKeys } from '@/lib/workflows-builder-ux'

/** Where a saved key's requests go, in the admin's words: a gateway of their own, or its base URL. */
function KeyEndpoint({ baseUrl }: { baseUrl: string }) {
	const gateway = parseCloudflareGatewayUrl(baseUrl)
	if (!gateway) {
		return <span className="font-mono text-xs text-muted-foreground">{baseUrl}</span>
	}
	return (
		<>
			<Badge variant="outline">Cloudflare AI Gateway: {gateway.gatewayId}</Badge>
			{!gateway.unified && (
				<span className="text-xs text-muted-foreground">
					One provider only ({baseUrl.split('/').slice(6).join('/')}). To use them all, add the
					gateway again as a Cloudflare AI Gateway.
				</span>
			)}
		</>
	)
}

const ByokKeyRow = memo(function ByokKeyRow({
	item,
	locked,
	isBusy,
	testing,
	deleting,
	onTest,
	onRotate,
	onDelete,
}: {
	item: OrgProviderKeyMetadata
	locked: boolean
	isBusy: boolean
	testing: boolean
	deleting: boolean
	onTest?: (provider: string) => void
	onRotate?: (provider: string) => void
	onDelete?: (provider: string) => void
}) {
	return (
		<li
			className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3"
			data-byok-key={item.provider}
			aria-busy={isBusy}
		>
			<span className="font-mono text-sm">{item.provider}</span>
			<span className="font-mono text-xs text-muted-foreground">••••{item.last4}</span>
			<Badge variant={item.status === 'active' ? 'secondary' : 'outline'}>
				{byokKeyStatusLabel(item.status)}
			</Badge>
			{item.gatewayId ? (
				<Badge variant="outline" className="font-mono text-xs">
					gateway: {item.gatewayId}
				</Badge>
			) : null}
			{item.baseUrl ? <KeyEndpoint baseUrl={item.baseUrl} /> : null}
			{item.verifiedAt ? (
				<span
					className="text-emerald-700 text-xs dark:text-emerald-400"
					title={`Verified ${item.verifiedAt}`}
				>
					Verified
				</span>
			) : null}
			<span className="ml-auto flex gap-2">
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={locked}
					onClick={() => onTest?.(item.provider)}
				>
					{testing && <Spinner />}
					Test connection
				</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={locked}
					onClick={() => onRotate?.(item.provider)}
				>
					Rotate
				</Button>
				<ConfirmButton
					label="Delete"
					size="sm"
					title={`Delete the ${item.provider} key?`}
					description={byokDeleteDescription(item.provider)}
					pending={deleting}
					disabled={locked}
					onConfirm={() => onDelete?.(item.provider)}
				/>
			</span>
		</li>
	)
})

export const ByokKeysList = memo(function ByokKeysList({
	keys,
	loading,
	failed,
	locked,
	pending,
	onTest,
	onRotate,
	onDelete,
}: {
	keys: OrgProviderKeyMetadata[]
	loading: boolean
	failed?: FailedQuery
	locked: boolean
	pending: ByokPendingAction | null
	onTest?: (provider: string) => void
	onRotate?: (provider: string) => void
	onDelete?: (provider: string) => void
}) {
	const [search, setSearch] = useState('')
	const [filter, setFilter] = useState<ByokKeyFilter>('all')
	const summary = useMemo(() => summarizeByokKeys(keys), [keys])
	const filteredKeys = useMemo(
		() => filterByokKeys(keys, { filter, query: search }),
		[keys, filter, search],
	)

	if (loading) return <Skeleton className="h-10 w-full" />
	if (failed) return <LoadError title="Could not load provider keys" query={failed} />
	if (keys.length === 0) {
		return <p className="text-sm text-muted-foreground">No provider keys yet. Add one below.</p>
	}
	const hasActiveFilter = filter !== 'all' || search.trim().length > 0
	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center gap-1.5 text-xs" data-byok-keys-summary>
				<Badge variant="outline" className="text-[11px] tabular-nums">
					{summary.total} {summary.total === 1 ? 'key' : 'keys'}
				</Badge>
				{summary.verified > 0 && (
					<Badge
						variant="outline"
						className="border-emerald-500/40 text-[11px] text-emerald-700 tabular-nums dark:text-emerald-400"
					>
						{summary.verified} verified
					</Badge>
				)}
				{summary.gateway > 0 && (
					<Badge variant="secondary" className="text-[11px] tabular-nums">
						{summary.gateway} gateway / custom URL
					</Badge>
				)}
			</div>
			{keys.length > 2 && (
				<div className="flex flex-wrap items-center gap-2">
					<div className="relative min-w-44 max-w-xs flex-1">
						<SearchIcon
							aria-hidden="true"
							className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							value={search}
							disabled={locked}
							onChange={(e) => setSearch(e.target.value)}
							placeholder="Filter keys by provider, gateway, or URL…"
							aria-label="Filter provider keys"
							className="pl-8"
						/>
					</div>
					{search && (
						<Button
							type="button"
							size="icon-xs"
							variant="ghost"
							disabled={locked}
							aria-label="Clear key search"
							onClick={() => setSearch('')}
						>
							<XIcon aria-hidden="true" className="size-3.5" />
						</Button>
					)}
					<div
						className="flex flex-wrap items-center gap-1"
						role="group"
						aria-label="Filter keys by status"
					>
						{(
							[
								['all', `All (${summary.total})`],
								['verified', `Verified (${summary.verified})`],
								['unverified', `Unverified (${summary.unverified})`],
								...(summary.gateway > 0
									? ([['gateway', `Gateway (${summary.gateway})`]] as const)
									: []),
							] as const
						).map(([value, label]) => (
							<Button
								key={value}
								type="button"
								size="xs"
								disabled={locked}
								variant={filter === value ? 'secondary' : 'outline'}
								aria-pressed={filter === value}
								onClick={() => setFilter(value)}
							>
								{label}
							</Button>
						))}
					</div>
				</div>
			)}
			{filteredKeys.length === 0 ? (
				<div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
					<span>No provider keys match this filter.</span>
					{hasActiveFilter && (
						<Button
							type="button"
							size="xs"
							variant="outline"
							disabled={locked}
							onClick={() => {
								setFilter('all')
								setSearch('')
							}}
						>
							Clear filters
						</Button>
					)}
				</div>
			) : (
				<ul className="flex flex-col gap-2">
					{filteredKeys.map((key) => (
						<ByokKeyRow
							key={key.id}
							item={key}
							locked={locked}
							isBusy={pending?.provider === key.provider}
							testing={pending?.action === 'test' && pending.provider === key.provider}
							deleting={pending?.action === 'delete' && pending.provider === key.provider}
							onTest={onTest}
							onRotate={onRotate}
							onDelete={onDelete}
						/>
					))}
				</ul>
			)}
		</div>
	)
})
