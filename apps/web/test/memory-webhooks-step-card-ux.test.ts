import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemoryEditorView } from '../src/components/agent-memory'
import { TemplateHint } from '../src/components/agent-settings/workflow-step-card'
import { WebhookCurlTester } from '../src/components/agent-webhooks'
import {
	appendTemplateVariable,
	buildMemoryFilename,
	buildWebhookCurl,
	buildWebhookSamplePayload,
	countMemoryWords,
	draftAfterSave,
	isMemorySaveShortcut,
	memoryModeAfterChange,
	memoryModeAfterRevert,
	shouldShowMemoryPreview,
	summarizeStepCardMeta,
} from '../src/lib/memory-webhooks-ux'

describe('memory-webhooks-ux pure helpers', () => {
	it('counts memory words across Unicode whitespace and builds safe markdown filenames', () => {
		expect(countMemoryWords('')).toBe(0)
		expect(countMemoryWords('   \n\t\v\u00a0\u2028\u2029\u3000  ')).toBe(0)
		expect(countMemoryWords('alpha\u00a0beta\u3000gamma\vdelta\u2028epsilon')).toBe(5)
		expect(countMemoryWords('Prefers concise Rust answers\nand bullet lists.')).toBe(7)
		expect(buildMemoryFilename('Agent_Support 01')).toBe('memory-agent-support-01.md')
		expect(buildMemoryFilename('!!!')).toBe('memory-agent.md')
	})

	it('builds one signed Standard Webhooks curl from the single sample payload', () => {
		const curl = buildWebhookCurl({
			url: 'https://hare.example.com/webhooks/abc',
			secret: 'whsec_test123',
			workflow: 'triage',
		})
		expect(curl).toContain("SECRET='whsec_test123'")
		expect(curl).toContain('workflow.triage.test')
		expect(curl).toContain('webhook-signature: v1,$SIG')
		expect(buildWebhookSamplePayload('triage')).toEqual({
			event: 'workflow.triage.test',
			message: 'Hello from webhook test',
		})
		expect(buildWebhookSamplePayload(null)).toEqual({
			event: 'agent.ping',
			message: 'Hello from webhook test',
		})
		const noSecret = buildWebhookCurl({ url: 'https://hare.example.com/webhooks/abc' })
		expect(noSecret).toContain("SECRET='whsec_YOUR_WEBHOOK_SECRET'")
		expect(noSecret).toContain('agent.ping')
	})

	it('keeps only the Conditional badge on step cards', () => {
		const badges = summarizeStepCardMeta({
			id: 'review',
			type: 'agent',
			prompt: 'Check output',
			needs: ['draft', 'lint'],
			join: 'all',
			agentId: 'agent_reviewer',
			retries: 2,
			timeoutMinutes: 5,
			onError: 'continue',
			when: { step: 'draft', op: 'exists' },
		})
		expect(badges.map((b) => b.label)).toEqual(['Conditional'])
		// The default retries: 2 (and delegation / continue-on-error) show no badge.
		expect(
			summarizeStepCardMeta({
				id: 'plain',
				type: 'agent',
				prompt: 'Hi',
				needs: [],
				join: 'all',
				agentId: 'agent_reviewer',
				retries: 2,
				timeoutMinutes: 5,
				onError: 'continue',
			}),
		).toEqual([])
		expect(appendTemplateVariable('', '{{input}}')).toBe('{{input}}')
		expect(appendTemplateVariable('Summarize', '{{input}}')).toBe('Summarize {{input}}')
		expect(appendTemplateVariable('Summarize\n', '{{steps.draft.text}}')).toBe(
			'Summarize\n{{steps.draft.text}}',
		)
	})

	it('never switches to preview while typing or after revert (fix 1)', () => {
		expect(memoryModeAfterChange()).toBe('edit')
		expect(memoryModeAfterRevert()).toBe('edit')
		// Empty saved memory in preview: the textarea must stay visible so the
		// first typed character lands in it instead of flipping to preview.
		expect(shouldShowMemoryPreview('preview', '')).toBe(false)
		expect(shouldShowMemoryPreview('preview', 'x')).toBe(true)
		expect(shouldShowMemoryPreview('edit', 'x')).toBe(false)
	})

	it('treats Cmd/Ctrl+S without Alt/Shift as the save shortcut (fix 2)', () => {
		expect(isMemorySaveShortcut({ metaKey: true, ctrlKey: false, key: 's' })).toBe(true)
		expect(isMemorySaveShortcut({ metaKey: false, ctrlKey: true, key: 'S' })).toBe(true)
		expect(isMemorySaveShortcut({ metaKey: true, ctrlKey: false, shiftKey: true, key: 's' })).toBe(
			false,
		)
		expect(isMemorySaveShortcut({ metaKey: true, ctrlKey: false, altKey: true, key: 's' })).toBe(
			false,
		)
		expect(isMemorySaveShortcut({ metaKey: false, ctrlKey: false, key: 's' })).toBe(false)
		expect(isMemorySaveShortcut({ metaKey: true, ctrlKey: false, key: 'x' })).toBe(false)
	})

	it('keeps text typed while a save is in flight (fix 3)', () => {
		expect(draftAfterSave('saved text', 'saved text')).toBeNull()
		expect(draftAfterSave('newer text', 'saved text')).toBe('newer text')
		expect(draftAfterSave(null, 'saved text')).toBeNull()
	})
})

describe('MemoryEditorView, WebhookCurlTester, and TemplateHint SSR markup', () => {
	it('renders Edit/Preview toggle, word count, budget progress bar, and Save/Revert actions', () => {
		const html = renderToStaticMarkup(
			createElement(MemoryEditorView, {
				agentId: 'helper-1',
				value: 'Always reply in TypeScript.',
				dirty: true,
				saving: false,
				maxTokens: 2000,
				onChange: () => undefined,
				onSave: () => undefined,
				onRevert: () => undefined,
				onClear: () => undefined,
			}),
		)
		expect(html).toContain('data-agent-memory-editor')
		expect(html).toContain('aria-label="Memory editor view"')
		expect(html).toContain('4 words')
		expect(html).toContain('Unsaved')
		expect(html).toContain('Save memory')
		expect(html).toContain('Revert')
		expect(html).toContain('aria-label="More memory actions"')
	})

	it('strips remote images in preview mode and resets toggle state when memory is empty', () => {
		const previewHtml = renderToStaticMarkup(
			createElement(MemoryEditorView, {
				agentId: 'helper-1',
				value: 'Hello ![pixel](https://attacker.example/pixel.png)',
				dirty: false,
				saving: false,
				maxTokens: 2000,
				defaultMode: 'preview',
				onChange: () => undefined,
				onSave: () => undefined,
				onRevert: () => undefined,
				onClear: () => undefined,
			}),
		)
		expect(previewHtml).toContain('data-agent-memory-preview')
		expect(previewHtml).not.toContain('<img')
		expect(previewHtml).not.toContain('<label')

		const emptyPreviewHtml = renderToStaticMarkup(
			createElement(MemoryEditorView, {
				agentId: 'helper-1',
				value: '',
				dirty: false,
				saving: false,
				maxTokens: 2000,
				defaultMode: 'preview',
				onChange: () => undefined,
				onSave: () => undefined,
				onRevert: () => undefined,
				onClear: () => undefined,
			}),
		)
		expect(emptyPreviewHtml).toContain('<textarea')
		expect(emptyPreviewHtml).not.toContain('data-agent-memory-preview')
		expect(emptyPreviewHtml).toMatch(/aria-pressed="true"[^>]*>.*Edit/)
		expect(emptyPreviewHtml).toMatch(/aria-pressed="false"[^>]*disabled=""[^>]*>.*Preview/)
	})

	it('renders the single webhook curl sample without preset buttons or header badges', () => {
		const html = renderToStaticMarkup(
			createElement(WebhookCurlTester, {
				url: 'https://hare.example.com/webhooks/hook-1',
				secret: null,
				workflow: null,
				defaultOpen: true,
			}),
		)
		expect(html).toContain('data-webhook-curl-tester')
		expect(html).toContain('agent.ping')
		expect(html).not.toContain('Support ticket')
	})

	it('renders clickable template insertion chips with code variables', () => {
		const html = renderToStaticMarkup(
			createElement(TemplateHint, {
				uses: ['{{input}}', '{{steps.draft.text}}'],
				onInsert: () => undefined,
			}),
		)
		expect(html).toContain('data-workflow-template-hint')
		expect(html).toContain('title="Insert {{input}}"')
		expect(html).toContain('title="Insert {{steps.draft.text}}"')
		expect(html).toContain('{{steps.draft.text}}')
	})
})
