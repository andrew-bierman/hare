import { queryOptions } from '@tanstack/react-query'
import type { HareAgent, HareChatCallables } from '@/lib/hare-chat'

/** The URL when it is https, else null; MCP sign-in URLs come from the server's own metadata. */
export function httpsUrl(url: string | null) {
	try {
		return url && new URL(url).protocol === 'https:' ? url : null
	} catch {
		return null
	}
}

/** A callable as query options, keyed under the agent so a reconnect refetches them all. */
export function callQuery<K extends keyof HareChatCallables>(
	{ agent, agentId }: { agent: HareAgent; agentId: string },
	method: K,
	...args: Parameters<HareChatCallables[K]>
) {
	const run = agent.stub[method] as (
		...a: Parameters<HareChatCallables[K]>
	) => Promise<Awaited<ReturnType<HareChatCallables[K]>>>
	return queryOptions({
		queryKey: ['hare-chat', agentId, method, ...args] as const,
		queryFn: () => run(...args),
	})
}
