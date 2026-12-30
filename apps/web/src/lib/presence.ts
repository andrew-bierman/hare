// What the agent is doing, as one value, so every place that shows its persona agrees.
import { isToolUIPart, type UIMessage } from 'ai'
import { plainActivity } from '@/lib/plain-activity'
import { toolName, toolPartDisplayTitle } from '@/lib/tool-call-summary'

export type PersonaState =
	| 'idle'
	| 'listening'
	| 'thinking'
	| 'tool'
	| 'speaking'
	| 'approval'
	| 'happy'
	| 'error'
	| 'asleep'

export const PERSONA_STATE_LABELS: Record<PersonaState, string> = {
	idle: 'Ready',
	listening: 'Listening',
	thinking: 'Thinking',
	tool: 'Using a tool',
	speaking: 'Speaking',
	approval: 'Needs approval',
	happy: 'Happy',
	error: 'Something went wrong',
	asleep: 'Resting',
}

const ACTIVE_STATES: ReadonlySet<PersonaState> = new Set(['thinking', 'tool', 'speaking'])

/** Whether moving from `prev` to `next` finished a reply successfully and should show a brief happy beat. */
export function nextDelight(
	prev: PersonaState | undefined,
	next: PersonaState,
	blocked = false,
): boolean {
	return !blocked && prev !== undefined && ACTIVE_STATES.has(prev) && next === 'idle'
}

export interface Presence {
	state: PersonaState
	/** What a running tool is doing, or what one waiting for approval asks to do, in plain words. */
	activity?: string
}

/** The last reply's tool call that is waiting for the member, or still running. */
export function openToolCall(message: UIMessage | undefined) {
	if (message?.role !== 'assistant') return undefined
	let running: { activity: string; approval: boolean } | undefined
	for (const part of message.parts) {
		if (!isToolUIPart(part)) continue
		const words = plainActivity({ name: toolName(part), title: toolPartDisplayTitle(part) })
		if (part.state === 'approval-requested') return { activity: words.ask, approval: true }
		if (part.state === 'input-streaming' || part.state === 'input-available') {
			running = { activity: words.doing, approval: false }
		}
	}
	return running
}

/**
 * The thread's own presence. What needs the member comes first, then what failed, then what the agent is
 * doing. A call overrides this: see `callPresence` in voice-call.
 */
export function threadPresence({
	last,
	busy,
	failed,
	connected,
	readingAloud,
}: {
	last: UIMessage | undefined
	busy: boolean
	failed: boolean
	connected: boolean
	readingAloud: boolean
}): Presence {
	const call = openToolCall(last)
	if (call?.approval) return { state: 'approval', activity: call.activity }
	if (failed) return { state: 'error' }
	if (!connected) return { state: 'asleep' }
	if (busy) {
		if (call) return { state: 'tool', activity: call.activity }
		const answering = last?.role === 'assistant' && last.parts.at(-1)?.type === 'text'
		return { state: answering ? 'speaking' : 'thinking' }
	}
	return { state: readingAloud ? 'speaking' : 'idle' }
}
