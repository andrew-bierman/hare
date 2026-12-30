// Version history for an agent: every saved version, newest first, with a restore action that saves
// a copy of an earlier one as the new active version.
import type { apiV1AgentVersionSummary } from '@hare/definition'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { HistoryIcon } from 'lucide-react'
import { toast } from 'sonner'
import type { z } from 'zod'
import { ConfirmButton } from '@/components/confirm-button'
import { LocalDateTime } from '@/components/local-time'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldDescription, FieldLegend, FieldSet } from '@/components/ui/field'
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from '@/components/ui/item'
import { Spinner } from '@/components/ui/spinner'
import { agentVersionsQuery, restoreAgentVersion } from '@/lib/agent-versions'

export type AgentVersionSummary = z.infer<typeof apiV1AgentVersionSummary>

export function AgentVersionsView({
	versions,
	nextBefore,
	canRestore,
	restoringId = null,
	loadingOlder = false,
	olderError = null,
	onRestore,
	onLoadOlder,
}: {
	versions: AgentVersionSummary[]
	nextBefore: number | null
	canRestore: boolean
	/** The version being restored; every restore control is disabled until it settles. */
	restoringId?: string | null
	loadingOlder?: boolean
	olderError?: string | null
	onRestore: (version: AgentVersionSummary) => void
	onLoadOlder: () => void
}) {
	return (
		<FieldSet>
			<FieldLegend>Version history</FieldLegend>
			<FieldDescription>
				Every save creates a version. Restoring an earlier one saves a copy of it as the newest
				version, so nothing in the history is lost.
			</FieldDescription>

			{versions.length === 0 ? (
				<FieldDescription>This agent has no saved versions yet.</FieldDescription>
			) : (
				<ul className="flex flex-col gap-2.5">
					{versions.map((version) => (
						<Item key={version.id} variant="outline" size="sm" asChild>
							<li>
								<ItemContent>
									<ItemTitle>
										Version {version.number}
										{version.active && <Badge variant="secondary">Active</Badge>}
									</ItemTitle>
									<ItemDescription>
										<LocalDateTime value={version.createdAt} /> ·{' '}
										{version.createdBy?.name ?? 'Unknown'}
									</ItemDescription>
								</ItemContent>
								{canRestore && !version.active && (
									<ItemActions>
										<ConfirmButton
											label={`Restore version ${version.number}`}
											icon={<HistoryIcon />}
											variant="outline"
											size="sm"
											title={`Restore version ${version.number}?`}
											description="Creates a new version with these settings and makes it active. Unsaved edits are discarded."
											pending={restoringId === version.id}
											disabled={restoringId !== null}
											onConfirm={() => onRestore(version)}
										/>
									</ItemActions>
								)}
							</li>
						</Item>
					))}
				</ul>
			)}

			{olderError && (
				<Alert variant="destructive">
					<AlertTitle>Could not load older versions</AlertTitle>
					<AlertDescription>{olderError}</AlertDescription>
				</Alert>
			)}

			{nextBefore !== null && (
				<div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={loadingOlder}
						aria-label={`Load versions older than version ${nextBefore}`}
						onClick={onLoadOlder}
					>
						{loadingOlder && <Spinner />}
						Load older
					</Button>
				</div>
			)}
		</FieldSet>
	)
}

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
	const query = useInfiniteQuery(agentVersionsQuery(orgId, agentId))

	const restore = useMutation({
		mutationFn: (version: AgentVersionSummary) => restoreAgentVersion(orgId, agentId, version.id),
		onSuccess: async ({ versionNumber, restoredFromNumber }) => {
			toast.success(`Restored version ${restoredFromNumber} as version ${versionNumber}`)
			// Covers this list and the settings query, whose new version number remounts the form.
			await queryClient.invalidateQueries({ queryKey: ['agents'] })
		},
		onError: (error) => toast.error(error.message),
	})

	if (query.isPending) {
		return (
			<div className="flex items-center gap-2 text-sm text-muted-foreground">
				<Spinner />
				Loading version history…
			</div>
		)
	}

	if (!query.data) {
		return (
			<Alert variant="destructive">
				<AlertTitle>Could not load version history</AlertTitle>
				<AlertDescription>{query.error.message}</AlertDescription>
			</Alert>
		)
	}

	return (
		<AgentVersionsView
			versions={query.data.pages.flatMap((page) => page.versions)}
			nextBefore={query.data.pages.at(-1)?.nextBefore ?? null}
			canRestore={canEdit}
			restoringId={restore.isPending ? restore.variables.id : null}
			loadingOlder={query.isFetchingNextPage}
			olderError={query.isFetchNextPageError ? query.error.message : null}
			onRestore={(version) => restore.mutate(version)}
			onLoadOlder={() => void query.fetchNextPage()}
		/>
	)
}
