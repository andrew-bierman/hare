// Pausing and resuming an agent, shared by its settings and its chat.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient, unwrap } from './api-client'

export function useSetAgentPaused({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	return useMutation({
		mutationFn: async (paused: boolean) =>
			unwrap(
				await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).paused.put({ paused }),
			),
		onSuccess: async ({ paused }) => {
			toast.success(paused ? 'Agent paused' : 'Agent resumed')
			await queryClient.invalidateQueries({ queryKey: ['agents'] })
		},
		onError: (error) => {
			toast.error(error.message)
		},
	})
}
