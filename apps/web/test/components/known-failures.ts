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
	'ai-elements/sources.tsx': [320, 390, 768],
	'ai-elements/task.tsx': [320, 390, 768],
	'byok-keys.tsx (rotate failed)': [320],
	'byok-keys.tsx (saved keys)': [320, 390, 768],
	'chat.tsx': [320, 390],
	'chat/chat-activity.tsx': [320, 390, 768],
	'chat/chat-composer.tsx (slash menu and queue)': [320, 390, 768],
	'chat/chat-message.tsx': [320, 390, 768],
	'chat/chat-run-rows.tsx': [320, 390, 768],
	'daily-bar-chart.tsx': [320],
	'home-dashboard.tsx': [320, 390, 768],
	'landing-page.tsx': [320, 390],
	'route-fallbacks.tsx (error page)': [320, 390],
	'timezone-combobox.tsx': [320],
	'tool-output-viewer-dialog.tsx': [320, 390, 768],
	'tool-output-viewer.tsx': [320, 390, 768],
	'ui/tabs.tsx': [320, 390],
	'usage/usage-summary-section.tsx': [320],
	'usage/usage-summary-section.tsx (timezone list open)': [320],
	'voice-call.tsx (bar away from chat)': [320, 390],
	'workflow-runs.tsx (form and list)': [320, 390],
}
