// TanStack Query helpers for an agent's version history and rollback via Eden `/api/v1`.
import { infiniteQueryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const agentVersionsQuery = (orgId: string, agentId: string) =>
	infiniteQueryOptions({
		queryKey: ['agents', orgId, agentId, 'versions'] as const,
		queryFn: async ({ pageParam }) =>
			unwrap(
				await (
					await apiClient()
				).v1
					.orgs({ orgId })
					.agents({ agentId })
					.versions.get({ query: { before: pageParam } }),
			),
		initialPageParam: undefined as number | undefined,
		getNextPageParam: (page) => page.nextBefore ?? undefined,
		enabled: Boolean(orgId && agentId),
	})

export async function restoreAgentVersion(orgId: string, agentId: string, versionId: string) {
	return unwrap(
		await (
			await apiClient()
		).v1
			.orgs({ orgId })
			.agents({ agentId })
			.versions({ versionId })
			.restore.post(),
	)
}
