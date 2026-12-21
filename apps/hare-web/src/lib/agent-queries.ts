import { queryOptions } from '@tanstack/react-query'
import { getNewAgentOptions, listAgents } from './agents'

export const agentsQuery = queryOptions({
	queryKey: ['agents'],
	queryFn: () => listAgents(),
})

export const newAgentOptionsQuery = queryOptions({
	queryKey: ['agents', 'new-options'],
	queryFn: () => getNewAgentOptions(),
	staleTime: 5 * 60_000,
})
