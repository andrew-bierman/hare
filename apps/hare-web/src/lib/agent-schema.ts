// Shared by the client and the server functions.
import { z } from 'zod'
import type { OrgRole } from './auth-guards'

/** Who may create and edit agents (every member chats). */
export const AGENT_ADMIN_ROLES: OrgRole[] = ['owner', 'admin']

export const CreateAgentInput = z.object({
	templateId: z.string().min(1),
	name: z.string().trim().min(1, 'Name is required').max(80),
	modelId: z.string().min(1, 'Pick a model'),
})
export type CreateAgentInput = z.infer<typeof CreateAgentInput>
