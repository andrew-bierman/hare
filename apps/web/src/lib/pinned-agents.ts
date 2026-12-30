// The agents a member keeps in the sidebar, per organization. A browser preference, like the theme.
import { useCallback, useSyncExternalStore } from 'react'

const key = (orgId: string) => `hare:pinned-agents:v1:${orgId}`
const listeners = new Set<() => void>()

export function parsePinned(raw: string | null): string[] {
	try {
		const value: unknown = JSON.parse(raw ?? '[]')
		return Array.isArray(value) ? value.filter((id) => typeof id === 'string') : []
	} catch {
		return []
	}
}

export function togglePinned({ ids, agentId }: { ids: string[]; agentId: string }): string[] {
	return ids.includes(agentId) ? ids.filter((id) => id !== agentId) : [...ids, agentId]
}

function subscribe(listener: () => void) {
	listeners.add(listener)
	window.addEventListener('storage', listener)
	return () => {
		listeners.delete(listener)
		window.removeEventListener('storage', listener)
	}
}

export function usePinnedAgents(orgId: string) {
	// The stored string is the snapshot: it only changes identity when the pins do.
	const raw = useSyncExternalStore(
		subscribe,
		() => localStorage.getItem(key(orgId)),
		() => null,
	)
	const ids = parsePinned(raw)
	const toggle = useCallback(
		(agentId: string) => {
			const next = togglePinned({ ids: parsePinned(localStorage.getItem(key(orgId))), agentId })
			localStorage.setItem(key(orgId), JSON.stringify(next))
			for (const listener of listeners) listener()
		},
		[orgId],
	)
	return { ids, toggle }
}
