// What the chat shows, as pure functions over the agent's messages. Ported from Tern `src/client/chat.tsx`
// and `src/client/lib/connection.ts`.
import { isToolUIPart, type UIMessage } from 'ai'

/** How the socket to the agent stands, as the chat shows it. */
export type ConnectionStatus = 'connected' | 'connecting' | 'reconnecting' | 'offline'

/**
 * `online` is the device's network state, `identified` whether the agent accepted the socket, and
 * `connectedBefore` whether it ever had on this page load.
 */
export function connectionStatus(options: {
	online: boolean
	identified: boolean
	connectedBefore: boolean
}): ConnectionStatus {
	if (!options.online) return 'offline'
	if (options.identified) return 'connected'
	return options.connectedBefore ? 'reconnecting' : 'connecting'
}

/**
 * Id prefix of the summary message a compaction shows in place of older messages (`COMPACTION_PREFIX` in
 * `agents/sessions`, which would pull the session store into the browser bundle if imported here).
 */
export const SUMMARY_ID_PREFIX = 'compaction_'

/** The messages after the newest compaction summary: the window the agent keeps verbatim. */
export function recentWindow(messages: readonly UIMessage[]) {
	let lastSummary = -1
	messages.forEach((m, i) => {
		if (m.id.startsWith(SUMMARY_ID_PREFIX)) lastSummary = i
	})
	return messages.slice(lastSummary + 1)
}

/**
 * The thread to draw: paged-in older messages (oldest first) ahead of the live window, or the live
 * messages as they are while nothing older is loaded.
 */
export function shownMessages(
	messages: readonly UIMessage[],
	recent: readonly UIMessage[],
	older: readonly UIMessage[],
) {
	if (older.length === 0) return messages
	const live = new Set(recent.map((m) => m.id))
	return [...older.filter((m) => !live.has(m.id)), ...recent]
}

/**
 * Whether a turn in progress shows nothing moving: no reply yet, or the reply's last part is finished
 * (a step ended, a tool returned) while the model works on the next step.
 */
export function awaitingOutput(last: UIMessage | undefined) {
	if (last?.role !== 'assistant') return true
	const part = last.parts.at(-1)
	if (!part || part.type === 'step-start') return true
	return isToolUIPart(part) && (part.state === 'output-available' || part.state === 'output-error')
}

/** A tool's display name: no `tool-` part prefix, no `tool_<server id>_` MCP prefix, spaces for underscores. */
export function toolTitle(name: string) {
	return name
		.replace(/^tool-/, '')
		.replace(/^tool_[A-Za-z0-9]+_/, '')
		.replaceAll('_', ' ')
}

/**
 * The ids of messages waiting behind the reply in progress, from a `cf_agent_chat_messages` frame;
 * undefined for any other frame. The chat hook draws queued messages last but does not mark them.
 */
export function queuedIdsFromFrame(data: unknown): string[] | undefined {
	if (typeof data !== 'string' || !data.includes('cf_agent_chat_messages')) return undefined
	try {
		const frame = JSON.parse(data) as { type?: string; queuedMessageIds?: unknown }
		if (frame.type !== 'cf_agent_chat_messages') return undefined
		return Array.isArray(frame.queuedMessageIds)
			? frame.queuedMessageIds.filter((id): id is string => typeof id === 'string')
			: []
	} catch {
		return undefined
	}
}

/** The text a copy action takes from a message. */
export function messageText(message: UIMessage) {
	return message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n\n')
}
