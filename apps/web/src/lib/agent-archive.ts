// Archiving and restoring an agent. Archiving is undone from the toast or the Agents page's Archived view.
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { apiClient, unwrap } from './api-client'

async function setArchived(options: {
	queryClient: QueryClient
	orgId: string
	agentId: string
	archived: boolean
}) {
	const { queryClient, orgId, agentId, archived } = options
	unwrap(
		await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).archived.put({ archived }),
	)
	// The prefix covers both the agents list and the archived one.
	await Promise.all([
		queryClient.invalidateQueries({ queryKey: ['agents', orgId] }),
		queryClient.invalidateQueries({ queryKey: ['activity', orgId] }),
	])
}

export function useSetAgentArchived({ orgId, agentId }: { orgId: string; agentId: string }) {
	const queryClient = useQueryClient()
	const onError = (error: Error) => toast.error(error.message)
	return useMutation({
		mutationFn: async (archived: boolean) => {
			await setArchived({ queryClient, orgId, agentId, archived })
			return archived
		},
		onSuccess: (archived) => {
			if (!archived) {
				toast.success('Agent restored')
				return
			}
			toast.success('Agent archived', {
				description: 'Find it on the Agents page under Archived.',
				action: {
					label: 'Undo',
					onClick: () => {
						setArchived({ queryClient, orgId, agentId, archived: false }).catch(onError)
					},
				},
			})
		},
		onError,
	})
}
