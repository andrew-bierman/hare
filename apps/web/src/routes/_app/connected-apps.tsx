import { isMcpScope, MCP_SCOPE_CATALOG } from '@hare/core/schemas'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { PlugIcon, Trash2Icon } from 'lucide-react'
import { toast } from 'sonner'
import { LocalDateTime } from '@/components/local-time'
import { LoadError } from '@/components/load-error'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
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
import { prefetchOnClient } from '@/lib/route-prefetch'

export const Route = createFileRoute('/_app/connected-apps')({
	loader: ({ context: { queryClient } }) =>
		prefetchOnClient({ queryClient, query: connectedAppsQuery() }),
	component: ConnectedAppsPage,
})

function scopeLabel(scope: string) {
	return isMcpScope(scope) ? MCP_SCOPE_CATALOG[scope].label : scope
}

function ConnectedAppsPage() {
	const queryClient = useQueryClient()
	const query = connectedAppsQuery()
	const list = useQuery(query)
	const { data, isPending, isError } = list

	const revokeMutation = useMutation({
		mutationFn: (consentId: string) => revokeConnectedAppRequest(consentId),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: query.queryKey })
			toast.success('Connected app revoked')
		},
		onError: (err) => {
			toast.error(err instanceof Error ? err.message : 'Failed to revoke connected app')
		},
	})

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
				) : data.apps.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>No connected apps</EmptyTitle>
							<EmptyDescription>
								When you authorize an MCP client, it will appear here so you can review its
								permissions or revoke access.
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ItemGroup>
						{data.apps.map((app) => (
							<Item key={app.consentId} variant="outline">
								<ItemMedia variant="icon">
									<PlugIcon className="size-4" />
								</ItemMedia>
								<ItemContent>
									<ItemTitle className="w-full">
										<span className="truncate">{app.clientName ?? app.clientId}</span>
										{app.clientDisabled ? <Badge variant="secondary">Disabled</Badge> : null}
									</ItemTitle>
									<div className="space-y-1.5">
										<div className="flex flex-wrap gap-1.5">
											{app.scopes.map((scope) => (
												<Badge key={scope} variant="outline">
													{scopeLabel(scope)}
												</Badge>
											))}
										</div>
										<div className="break-words text-xs text-muted-foreground">
											{app.organizationName
												? `Organization: ${app.organizationName}`
												: 'All organizations'}
											{' · '}
											Updated <LocalDateTime value={app.updatedAt} />
										</div>
									</div>
								</ItemContent>
								<ItemActions>
									<Button
										variant="outline"
										size="sm"
										disabled={revokeMutation.isPending}
										onClick={() => revokeMutation.mutate(app.consentId)}
									>
										<Trash2Icon className="mr-1.5 size-3.5" />
										Revoke
									</Button>
								</ItemActions>
							</Item>
						))}
					</ItemGroup>
				)}
			</div>
		</>
	)
}
