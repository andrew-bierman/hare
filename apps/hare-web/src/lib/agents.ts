// Server functions for agents; the logic lives in agents.server.ts.
import { createServerFn } from '@tanstack/react-start'
import { CreateAgentInput } from './agent-schema'
import { createOrgAgent, listOrgAgents, newAgentOptions, requestCtx } from './agents.server'

export const listAgents = createServerFn({ method: 'GET' }).handler(() =>
	listOrgAgents(requestCtx()),
)

export const getNewAgentOptions = createServerFn({ method: 'GET' }).handler(() =>
	newAgentOptions(requestCtx()),
)

export const createAgent = createServerFn({ method: 'POST' })
	.validator(CreateAgentInput)
	.handler(({ data }) => createOrgAgent({ ...requestCtx(), input: data }))
