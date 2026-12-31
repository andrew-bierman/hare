// TanStack Query helpers for an agent's settings and version saves via Eden `/api/v1`.
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const agentSettingsQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'settings'] as const,
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).settings.get()),
		enabled: Boolean(orgId && agentId),
	})

/** Only the saved definition, for pages that need none of the settings form's catalogs. */
export const agentDefinitionQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'definition'] as const,
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).definition.get()),
		enabled: Boolean(orgId && agentId),
	})

export async function saveAgentRequest(orgId: string, agentId: string, definition: unknown) {
	return unwrap(
		await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).versions.post({ definition }),
	)
}

export const agentVersionsQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'versions'] as const,
		queryFn: async () =>
			unwrap(
				await (
					await apiClient()
				).v1
					.orgs({ orgId })
					.agents({ agentId })
					.versions.get({ query: {} }),
			),
		enabled: Boolean(orgId && agentId),
	})

export async function restoreVersionRequest(options: {
	orgId: string
	agentId: string
	versionNumber: number
}) {
	const { orgId, agentId, versionNumber } = options
	return unwrap(
		await (
			await apiClient()
		).v1
			.orgs({ orgId })
			.agents({ agentId })
			.versions.restore.post({ versionNumber }),
	)
}
