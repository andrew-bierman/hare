// Fakes for the agent socket, chat hook, sub-agent events, voice client and signed-in route context.
// A fixture sets `fake` in `render`; its .test.tsx points vi.mock at these.
import type { UIMessage } from 'ai'
import { useState } from 'react'

export const fake: {
	stub: Record<string, unknown>
	messages: UIMessage[]
	runs: Array<Record<string, unknown> & { runId: string; parentToolCallId: string }>
	chat: Record<string, unknown>
	voice: Record<string, unknown>
} = { stub: {}, messages: [], runs: [], chat: {}, voice: {} }

export function resetFake(next: Partial<typeof fake> = {}) {
	Object.assign(fake, { stub: {}, messages: [], runs: [], chat: {}, voice: {} }, next)
}

/** A stub method answers with `fake.stub[name]`; one not named answers with an empty list. */
const stub = new Proxy(
	{},
	{
		get: (_, name: string) => () => Promise.resolve(name in fake.stub ? fake.stub[name] : []),
	},
)

export const agentsReact = {
	useAgent: () =>
		useState(() => ({
			identified: true,
			ready: Promise.resolve(),
			state: null,
			connectionError: null,
			readyState: 1,
			addEventListener: () => {},
			removeEventListener: () => {},
			stub,
		}))[0],
	useAgentToolEvents: () => {
		const byCall: Record<string, unknown[]> = {}
		for (const run of fake.runs) {
			byCall[run.parentToolCallId] ??= []
			byCall[run.parentToolCallId]?.push(run)
		}
		return {
			runsById: Object.fromEntries(fake.runs.map((run) => [run.runId, run])),
			runsByToolCallId: byCall,
			getRunsForToolCall: (id: string) => byCall[id] ?? [],
		}
	},
}

export const thinkReact = {
	useAgentChat: () => ({
		messages: fake.messages,
		status: 'ready',
		error: undefined,
		isStreaming: false,
		isServerStreaming: false,
		isRecovering: false,
		isToolContinuation: false,
		sendMessage: async () => {},
		regenerate: async () => {},
		addToolApprovalResponse: () => {},
		clearError: () => {},
		...fake.chat,
	}),
}

export const voiceReact = {
	WebSocketVoiceTransport: class {},
	useVoiceAgent: () => ({
		status: 'listening',
		connected: true,
		isMuted: false,
		interimTranscript: null,
		error: null,
		startCall: async () => {},
		endCall: () => {},
		toggleMute: () => {},
		...fake.voice,
	}),
}

export const routeContext = () => ({
	session: { session: { activeOrganizationId: 'o' }, user: { id: 'u' } },
})
