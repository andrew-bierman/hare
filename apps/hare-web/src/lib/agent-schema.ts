// Shared by the client and the server functions.
import { isTimeZone } from '@hare/kit/browser'
import { z } from 'zod'
import type { OrgRole } from './auth-guards'

/** Who may create and edit agents (every member chats). */
export const AGENT_ADMIN_ROLES: OrgRole[] = ['owner', 'admin']

export const CreateAgentInput = z.object({
	templateId: z.string().min(1),
	name: z.string().trim().min(1, 'Name is required').max(80),
	modelId: z.string().min(1, 'Pick a model'),
	/** Creator's browser IANA timezone; defaults to UTC when omitted. */
	timezone: z.string().refine(isTimeZone, 'Not an IANA time zone').optional(),
})
export type CreateAgentInput = z.infer<typeof CreateAgentInput>

/** Save takes the whole definition; the server parses it with `AgentDefinitionV1` and checks the catalog. */
export const SaveAgentInput = z.object({ agentId: z.string().min(1), definition: z.unknown() })
export type SaveAgentInput = z.infer<typeof SaveAgentInput>

export const AgentIdInput = z.object({ agentId: z.string().min(1) })
