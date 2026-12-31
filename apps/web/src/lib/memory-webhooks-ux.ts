// Pure UX helpers for AgentMemory, AgentWebhooks curl, and Workflow StepCard metadata.
import { buildWebhookCurlSnippet } from '@/lib/skills-webhooks-ux'
import type { WorkflowStep } from '@/lib/workflow-edit'

export type MemoryEditorMode = 'edit' | 'preview'

/** Typing always returns the memory editor to the textarea, never the preview. */
export function memoryModeAfterChange(): MemoryEditorMode {
	return 'edit'
}

/** Reverting restores the saved text in the textarea, never the preview. */
export function memoryModeAfterRevert(): MemoryEditorMode {
	return 'edit'
}

/** Whether the preview pane (rather than the textarea) should be shown. */
export function shouldShowMemoryPreview(mode: MemoryEditorMode, value: string): boolean {
	return mode === 'preview' && value.length > 0
}

/** Cmd/Ctrl+S without Alt/Shift, regardless of key casing or which modifier was used. */
export function isMemorySaveShortcut(event: {
	metaKey: boolean
	ctrlKey: boolean
	altKey?: boolean
	shiftKey?: boolean
	key: string
}): boolean {
	return (
		(event.metaKey || event.ctrlKey) &&
		!event.altKey &&
		!event.shiftKey &&
		event.key.toLowerCase() === 's'
	)
}

/**
 * Draft to keep after a save succeeds: clear it only when it still holds the
 * text just saved, so edits typed while the save was in flight survive.
 */
export function draftAfterSave(draft: string | null, savedText: string): string | null {
	return draft === savedText ? null : draft
}

/** The one sample payload used by the webhook curl tester. */
export function buildWebhookSamplePayload(workflow?: string | null): Record<string, unknown> {
	return {
		event: workflow ? `workflow.${workflow}.test` : 'agent.ping',
		message: 'Hello from webhook test',
	}
}

/** Builds a Standard Webhooks HMAC-SHA256 `curl` test command for the sample payload. */
export function buildWebhookCurl(options: {
	url: string
	secret?: string | null
	workflow?: string | null
}): string {
	const payload = JSON.stringify(buildWebhookSamplePayload(options.workflow))
	return buildWebhookCurlSnippet({
		url: options.url,
		secret: options.secret,
		payload,
	})
}

function isUnicodeWhitespace(code: number): boolean {
	return (
		code === 0x20 ||
		(code >= 0x09 && code <= 0x0d) ||
		code === 0xa0 ||
		code === 0x1680 ||
		(code >= 0x2000 && code <= 0x200a) ||
		code === 0x2028 ||
		code === 0x2029 ||
		code === 0x202f ||
		code === 0x205f ||
		code === 0x3000 ||
		code === 0xfeff
	)
}

/** Zero-regex single-pass word count for AgentMemory editor stats. */
export function countMemoryWords(text: string): number {
	let words = 0
	let inWord = false
	for (let i = 0; i < text.length; i++) {
		if (isUnicodeWhitespace(text.charCodeAt(i))) {
			inWord = false
		} else if (!inWord) {
			words += 1
			inWord = true
		}
	}
	return words
}

/** Builds a safe Markdown filename for downloading a member's agent memory. */
export function buildMemoryFilename(agentId: string): string {
	const cleaned = agentId
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
	return `memory-${cleaned || 'agent'}.md`
}

export interface StepCardMetaBadge {
	readonly key: string
	readonly label: string
}

/** Step-card badges: only the conditional marker; other options live in the form fields. */
export function summarizeStepCardMeta(step: WorkflowStep): StepCardMetaBadge[] {
	return step.when ? [{ key: 'when', label: 'Conditional' }] : []
}

/** Appends a workflow template token (e.g. `{{input}}`) to a prompt with smart whitespace. */
export function appendTemplateVariable(currentText: string, token: string): string {
	if (!currentText) return token
	const lastChar = currentText[currentText.length - 1]
	const needsSpace = lastChar !== ' ' && lastChar !== '\n' && lastChar !== '\t'
	return needsSpace ? `${currentText} ${token}` : `${currentText}${token}`
}
