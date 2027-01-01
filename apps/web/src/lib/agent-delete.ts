// Deleting an agent, shared by its menus and settings. The server destroys every member's Durable
// Object instance first, then removes the D1 row (child rows cascade; ledger history survives).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useRouter } from '@tanstack/react-router'
import { toast } from 'sonner'
import { apiClient, unwrap } from './api-client'

export function useDeleteAgent({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const router = useRouter()
	return useMutation({
		mutationFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).delete()),
		onSuccess: async () => {
			// Refresh the lists that showed it, including the persisted offline copies of the same
			// queries, and leave the agent's own page, which is gone.
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ['agents', orgId] }),
				queryClient.invalidateQueries({ queryKey: ['activity', orgId] }),
			])
			toast.success('Agent deleted')
			if (router.state.location.pathname.endsWith(`/${agentId}`)) {
				void router.navigate({ to: '/agents' })
			}
		},
		onError: (error) => {
			toast.error(error.message)
		},
	})
}
