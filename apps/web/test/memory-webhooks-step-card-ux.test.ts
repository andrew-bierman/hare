import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemoryEditorView } from '../src/components/agent-memory'
import { TemplateHint } from '../src/components/agent-settings/workflow-step-card'
import { WebhookCurlTester } from '../src/components/agent-webhooks'
import {
	appendTemplateVariable,
	buildMemoryFilename,
	buildWebhookPresetCurl,
	countMemoryWords,
	STANDARD_WEBHOOK_HEADERS,
	summarizeStepCardMeta,
	WEBHOOK_PAYLOAD_PRESETS,
} from '../src/lib/memory-webhooks-ux'

describe('memory-webhooks-ux pure helpers', () => {
	it('counts memory words and builds safe markdown filenames', () => {
		expect(countMemoryWords('')).toBe(0)
		expect(countMemoryWords('   \n\t  ')).toBe(0)
		expect(countMemoryWords('Prefers concise Rust answers\nand bullet lists.')).toBe(7)
		expect(buildMemoryFilename('Agent_Support 01')).toBe('memory-agent-support-01.md')
		expect(buildMemoryFilename('!!!')).toBe('memory-agent.md')
	})

	it('builds signed Standard Webhooks curl presets safely', () => {
		const ticketCurl = buildWebhookPresetCurl({
			url: 'https://hare.example.com/webhooks/abc',
			secret: 'whsec_test123',
			workflow: 'triage',
			presetId: 'ticket',
		})
		expect(ticketCurl).toContain("SECRET='whsec_test123'")
		expect(ticketCurl).toContain('workflow.triage.ticket_opened')
		expect(ticketCurl).toContain('SUP-1042')
		expect(ticketCurl).toContain('webhook-signature: v1,$SIG')

		const alertCurl = buildWebhookPresetCurl({
			url: 'https://hare.example.com/webhooks/abc',
			presetId: 'alert',
		})
		expect(alertCurl).toContain("SECRET='whsec_YOUR_WEBHOOK_SECRET'")
		expect(alertCurl).toContain('agent.alert_fired')
	})

	it('summarizes workflow step metadata badges and appends template tokens cleanly', () => {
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
		expect(badges.map((b) => b.label)).toEqual([
			'After 2',
			'Conditional',
			'Delegated',
			'2 retries',
			'Continue on error',
		])

		expect(appendTemplateVariable('', '{{input}}')).toBe('{{input}}')
		expect(appendTemplateVariable('Summarize', '{{input}}')).toBe('Summarize {{input}}')
		expect(appendTemplateVariable('Summarize\n', '{{steps.draft.text}}')).toBe(
			'Summarize\n{{steps.draft.text}}',
		)
	})
})

describe('MemoryEditorView, WebhookCurlTester, and TemplateHint SSR markup', () => {
	it('renders Edit/Preview toggle, word count, budget progress bar, and Download button', () => {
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
		expect(html).toContain('Download')
		expect(html).toContain('Save memory')
	})

	it('renders webhook payload presets and Standard Webhooks header badges when open', () => {
		const html = renderToStaticMarkup(
			createElement(WebhookCurlTester, {
				url: 'https://hare.example.com/webhooks/hook-1',
				secret: null,
				workflow: null,
				defaultOpen: true,
			}),
		)
		expect(html).toContain('data-webhook-curl-tester')
		for (const preset of WEBHOOK_PAYLOAD_PRESETS) {
			expect(html).toContain(preset.label)
		}
		for (const header of STANDARD_WEBHOOK_HEADERS) {
			expect(html).toContain(header)
		}
		expect(html).toContain('agent.ping')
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
