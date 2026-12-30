// Copying an agent's saved settings into a new agent in the same organization.
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { toast } from 'sonner'
import { apiClient, unwrap } from './api-client'

export function useDuplicateAgent({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const navigate = useNavigate()
	return useMutation({
		mutationFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).duplicate.post({})),
		onSuccess: async ({ id }) => {
			await queryClient.invalidateQueries({ queryKey: ['agents', orgId] })
			toast.success('Agent duplicated')
			void navigate({ to: '/chat/$agentId', params: { agentId: id } })
		},
		onError: (error) => {
			toast.error(error.message)
		},
	})
}
