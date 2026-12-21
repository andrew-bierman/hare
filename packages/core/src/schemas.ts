// Input schemas and role lists safe for the browser bundle (no db, no Elysia).
import { isTimeZone } from '@hare/kit/browser'
import { z } from 'zod'

export type OrgRole = 'owner' | 'admin' | 'member'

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

export const InviteIdInput = z.object({ invitationId: z.string().min(1) })
export type InviteIdInput = z.infer<typeof InviteIdInput>

export const AgentIdInput = z.object({ agentId: z.string().min(1) })
export type AgentIdInput = z.infer<typeof AgentIdInput>

/** Body for saving an agent version (`agentId` comes from the route path). */
export const SaveAgentBodyInput = z.object({ definition: z.unknown() })
export type SaveAgentBodyInput = z.infer<typeof SaveAgentBodyInput>

/** Save takes the whole definition; the server parses it with `AgentDefinitionV1` and checks the catalog. */
export const SaveAgentInput = z.object({ agentId: z.string().min(1), definition: z.unknown() })
export type SaveAgentInput = z.infer<typeof SaveAgentInput>
