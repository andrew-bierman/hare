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

/** The server-built settings spec: layout, control hints and the definition the form edits. */
export const agentSettingsSpecQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'settings-spec'] as const,
		queryFn: async () =>
			unwrap(
				await (await apiClient()).v1.orgs({ orgId }).agents({ agentId })['settings-spec'].get(),
			),
		enabled: Boolean(orgId && agentId),
	})

export async function saveAgentRequest(orgId: string, agentId: string, definition: unknown) {
	return unwrap(
		await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).versions.post({ definition }),
	)
}
