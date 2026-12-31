// Lets the command palette ask the open chat to do what its agent menu does.
export const AGENT_ACTION_EVENT = 'hare:agent-action'

export type AgentAction = 'details' | 'search'

export function requestAgentAction(action: AgentAction) {
	// After the palette has closed and given focus back, so the panel that opens can take it.
	setTimeout(() => window.dispatchEvent(new CustomEvent(AGENT_ACTION_EVENT, { detail: action })))
}
