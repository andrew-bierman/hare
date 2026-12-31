import { type PersonaLook, resolvePersona } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import { nextDelight, type PersonaState } from '@/lib/presence'

const DELIGHT_MS = 1600

/** Shows a brief `happy` beat when a reply finishes cleanly; skipped on mount, agent switch, or stop. */
export function useDelight(
	state: PersonaState,
	{ key, blocked = false }: { key?: string; blocked?: boolean } = {},
): PersonaState {
	const [happy, setHappy] = useState(false)
	const prevRef = useRef<{ key: string | undefined; state: PersonaState } | undefined>(undefined)

	useEffect(() => {
		const prev = prevRef.current
		prevRef.current = { key, state }
		if (!prev || prev.key !== key) {
			setHappy(false)
			return
		}
		if (nextDelight({ prev: prev.state, next: state, blocked: blocked })) {
			setHappy(true)
			const timer = window.setTimeout(() => setHappy(false), DELIGHT_MS)
			return () => window.clearTimeout(timer)
		}
		if (state !== 'idle') setHappy(false)
	}, [state, key, blocked])

	return happy && state === 'idle' && !blocked ? 'happy' : state
}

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
