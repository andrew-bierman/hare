// The ratchet: components that overflow today, by fixture and width. A listed case that stops
// failing fails the run until it is removed. Never add an entry for new work: fix the component.
export type Width = 320 | 390 | 768

export const KNOWN_FAILURES: Record<string, Width[]> = {
	'activity-card-primitives.tsx': [320, 390],
	'activity-cards.tsx': [320, 390, 768],
	'agent-inspector.tsx (apps tab)': [320, 390, 768],
	'agent-inspector.tsx (apps tab, short names)': [320, 390, 768],
	'agent-skills.tsx': [320, 390, 768],
	'ai-elements/prompt-input.tsx': [320, 390, 768],
	'byok-keys.tsx (rotate failed)': [320],
	'byok-keys.tsx (saved keys)': [320, 390, 768],
	'chat/chat-composer.tsx (slash menu and queue)': [320, 390, 768],
	'daily-bar-chart.tsx': [320],
	'home-dashboard.tsx': [320, 390, 768],
	'landing-page.tsx': [320, 390],
	'route-fallbacks.tsx (error page)': [320, 390],
	'timezone-combobox.tsx': [320],
	'ui/tabs.tsx': [320, 390],
	'usage/usage-summary-section.tsx': [320],
	'usage/usage-summary-section.tsx (timezone list open)': [320],
	'workflow-runs.tsx (form and list)': [320, 390],
}
