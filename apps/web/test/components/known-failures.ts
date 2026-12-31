// The ratchet: components that overflow today, by fixture and width. A listed case that stops
// failing fails the run until it is removed. Never add an entry for new work: fix the component.
export type Width = 320 | 390 | 768

export const KNOWN_FAILURES: Record<string, Width[]> = {
	'agent-skills.tsx': [320, 390, 768],
	'ai-elements/prompt-input.tsx': [320, 390, 768],
	'chat/chat-composer.tsx (slash menu and queue)': [320, 390, 768],
	'daily-bar-chart.tsx': [320],
	'route-fallbacks.tsx (error page)': [320, 390],
	'ui/tabs.tsx': [320, 390],
}
