import { type PersonaLook, resolvePersona } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { agentDefinitionQuery } from '@/lib/agent-settings'

/** The agent's persona and description; the automatic look until its definition has loaded. */
export function useAgentPersona({ orgId, agentId }: { orgId: string; agentId: string }): {
	look: PersonaLook
	description: string
} {
	const { data } = useQuery(agentDefinitionQuery(orgId, agentId))
	return {
		look: resolvePersona({ choice: data?.definition.persona, agentId }),
		description: data?.definition.description ?? '',
	}
}
