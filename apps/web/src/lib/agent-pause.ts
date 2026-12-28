// Pausing and resuming an agent, shared by its settings and its chat.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient, unwrap } from './api-client'
import { getHareDb } from './db'

export function useSetAgentPaused({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	return useMutation({
		mutationFn: async (paused: boolean) => {
			const agents = getHareDb(queryClient).agents(orgId)
			if (agents.has(agentId)) {
				// Pausing can apply optimistically; resuming must wait for the server so chat connect-token doesn't 403.
				const tx = agents.update(agentId, { optimistic: paused }, (draft) => {
					draft.status = paused ? 'suspended' : 'active'
				})
				await tx.when('settled')
				return { paused }
			}
			return unwrap(
				await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).paused.put({ paused }),
			)
		},
		onSuccess: async ({ paused }) => {
			toast.success(paused ? 'Agent paused' : 'Agent resumed')
			await queryClient.invalidateQueries({ queryKey: ['agents', orgId] })
		},
		onError: (error) => {
			toast.error(error.message)
		},
	})
}
