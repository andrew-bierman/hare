import type { CreateAgentInput } from '@hare/core/schemas'
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const agentsQuery = (orgId: string) =>
	queryOptions({
		queryKey: ['agents', orgId] as const,
		queryFn: async () => unwrap(await (await apiClient()).v1.orgs({ orgId }).agents.get()),
		enabled: Boolean(orgId),
	})

export const archivedAgentsQuery = (orgId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, 'archived'] as const,
		queryFn: async () => unwrap(await (await apiClient()).v1.orgs({ orgId }).agents.archived.get()),
		enabled: Boolean(orgId),
	})

export const newAgentOptionsQuery = (orgId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, 'new-options'] as const,
		queryFn: async () => unwrap(await (await apiClient()).v1.orgs({ orgId }).agents.options.get()),
		staleTime: 5 * 60_000,
		enabled: Boolean(orgId),
	})

export async function createAgentRequest(orgId: string, input: CreateAgentInput) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).agents.post(input))
}
