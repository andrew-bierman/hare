import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const exportAgentQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'export'] as const,
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).export.get()),
		enabled: Boolean(orgId && agentId),
	})

export async function previewImportRequest(orgId: string, definition: unknown) {
	return unwrap(
		await (await apiClient()).v1.orgs({ orgId }).agents.import.preview.post({ definition }),
	)
}

export async function importAgentRequest(orgId: string, definition: unknown) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).agents.import.post({ definition }))
}
