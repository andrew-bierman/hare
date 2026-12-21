// Shared by the client and the server functions.
import { z } from 'zod'

/** Save takes the whole definition; the server parses it with `AgentDefinitionV1` and checks the catalog. */
export const SaveAgentInput = z.object({ agentId: z.string().min(1), definition: z.unknown() })
export type SaveAgentInput = z.infer<typeof SaveAgentInput>

export const AgentIdInput = z.object({ agentId: z.string().min(1) })
