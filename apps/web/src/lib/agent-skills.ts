// TanStack Query options and Eden API helpers for an agent's `/slug` markdown skills.
import type { SaveAgentSkillBody } from '@hare/core'
import type { SkillStatus } from '@hare/kit/browser'
import { queryOptions } from '@tanstack/react-query'
import type { z } from 'zod'
import { apiClient, unwrap } from './api-client'

export type SaveAgentSkillPayload = z.input<typeof SaveAgentSkillBody>

export const agentSkillsQueryKey = (
	orgId: string,
	agentId: string,
	status: SkillStatus | 'all' = 'active',
) => ['agents', orgId, agentId, 'skills', status] as const

export const agentSkillsQuery = (
	orgId: string,
	agentId: string,
	status: SkillStatus | 'all' = 'active',
) =>
	queryOptions({
		queryKey: agentSkillsQueryKey(orgId, agentId, status),
		queryFn: async () =>
			unwrap(
				await (
					await apiClient()
				).v1
					.orgs({ orgId })
					.agents({ agentId })
					.skills.get({ query: { status } }),
			),
		enabled: Boolean(orgId && agentId),
		staleTime: 30_000,
	})

export async function saveAgentSkillRequest(options: {
	orgId: string
	agentId: string
	slug: string
	body: SaveAgentSkillPayload
}) {
	return unwrap(
		await (
			await apiClient()
		).v1
			.orgs({ orgId: options.orgId })
			.agents({ agentId: options.agentId })
			.skills({ slug: options.slug })
			.put(options.body),
	)
}

export async function archiveAgentSkillRequest(options: {
	orgId: string
	agentId: string
	slug: string
}) {
	return unwrap(
		await (
			await apiClient()
		).v1
			.orgs({ orgId: options.orgId })
			.agents({ agentId: options.agentId })
			.skills({ slug: options.slug })
			.delete(),
	)
}
