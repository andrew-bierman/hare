// TanStack Query helpers for an agent's inbound Standard Webhooks endpoint via Eden `/api/v1`.
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const agentWebhookQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'webhook'] as const,
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).webhook.get()),
		enabled: Boolean(orgId && agentId),
	})

export async function createOrRotateWebhook(orgId: string, agentId: string) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).webhook.post())
}

export async function setWebhookEnabled(orgId: string, agentId: string, enabled: boolean) {
	return unwrap(
		await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).webhook.patch({ enabled }),
	)
}

export async function deleteWebhook(orgId: string, agentId: string) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).webhook.delete())
}
