// Server functions for an agent's settings; the logic lives in agent-settings.server.ts.
import { queryOptions } from '@tanstack/react-query'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { AgentIdInput, SaveAgentInput } from './agent-schema'
import { agentSettings, saveAgentSettings } from './agent-settings.server'
import { requestCtx } from './agents.server'

export const getAgentSettings = createServerFn({ method: 'GET' })
	.validator(AgentIdInput)
	.handler(({ data }) => agentSettings({ ...requestCtx(), agentId: data.agentId }))

export const saveAgent = createServerFn({ method: 'POST' })
	.validator(SaveAgentInput)
	.handler(({ data }) =>
		saveAgentSettings({
			...requestCtx(),
			input: data,
			// The host this request reached: hare's own, never a valid MCP server.
			hareHost: (getRequestHeaders().get('host') ?? '').split(':')[0] ?? '',
		}),
	)

export const agentSettingsQuery = (agentId: string) =>
	queryOptions({
		queryKey: ['agents', agentId, 'settings'],
		queryFn: () => getAgentSettings({ data: { agentId } }),
	})
