// An agent's version history, with a way back to any of them.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { FieldDescription, FieldLegend, FieldSet } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { agentVersionsQuery, restoreVersionRequest } from '@/lib/agent-settings'

export function AgentVersions({
	orgId,
	agentId,
	canEdit,
}: {
	orgId: string
	agentId: string
	canEdit: boolean
}) {
	const queryClient = useQueryClient()
	const query = useQuery(agentVersionsQuery(orgId, agentId))
	const restore = useMutation({
		mutationFn: (versionNumber: number) => restoreVersionRequest({ orgId, agentId, versionNumber }),
		onSuccess: async ({ versionNumber }, restored) => {
			toast.success(`Restored version ${restored} as version ${versionNumber}`)
			await queryClient.invalidateQueries({ queryKey: ['agents'] })
		},
		onError: (error) => toast.error(error.message),
	})

	return (
		<FieldSet>
			<FieldLegend>History</FieldLegend>
			<FieldDescription>
				Every save, by a member or by the agent with their approval, is a version you can go back
				to.
			</FieldDescription>
			{query.isPending ? (
				<Skeleton className="h-24 w-full" />
			) : query.isError ? (
				<LoadError title="Could not load the history" query={query} />
			) : (
				<ul className="flex max-h-96 flex-col divide-y overflow-y-auto rounded-lg border">
					{query.data.versions.map((version) => (
						<li key={version.number} className="flex items-center justify-between gap-3 px-3 py-2">
							<div className="min-w-0 text-sm">
								<p className="flex flex-wrap items-center gap-2">
									<span className="font-medium">Version {version.number}</span>
									{version.active && <Badge variant="secondary">Current</Badge>}
									<span className="min-w-0 wrap-anywhere text-muted-foreground text-xs">
										<LocalDateTime value={version.createdAt} />
										{version.createdBy && ` · ${version.createdBy}`}
									</span>
								</p>
								{version.changed.length > 0 && (
									<p className="wrap-anywhere text-muted-foreground text-xs">
										{version.changed.slice(0, 6).join(', ')}
										{version.changed.length > 6 && ` and ${version.changed.length - 6} more`}
									</p>
								)}
							</div>
							{canEdit && !version.active && (
								<ConfirmButton
									label="Restore"
									ariaLabel={`Restore version ${version.number}`}
									variant="outline"
									size="sm"
									title={`Restore version ${version.number}?`}
									description="Its settings are saved as a new version and apply from the next message. The current version stays in the history."
									pending={restore.isPending && restore.variables === version.number}
									disabled={restore.isPending}
									onConfirm={() => restore.mutate(version.number)}
								/>
							)}
						</li>
					))}
				</ul>
			)}
		</FieldSet>
	)
}
