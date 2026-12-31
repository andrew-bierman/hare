// Deleting an agent, shared by its settings menu. The server destroys every member's Durable
// Object instance first, then removes the D1 row (child rows cascade; ledger history survives).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { apiClient, unwrap } from './api-client'

export function useDeleteAgent({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const navigate = useNavigate()
	return useMutation({
		mutationFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).delete()),
		onSuccess: async () => {
			// The deleted agent's page is gone: leave it, and refresh the lists that showed it,
			// including the persisted offline copies of the same queries.
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ['agents', orgId] }),
				queryClient.invalidateQueries({ queryKey: ['activity', orgId] }),
			])
			toast.success('Agent deleted')
			void navigate({ to: '/agents' })
		},
		onError: (error) => {
			toast.error(error.message)
		},
	})
}
