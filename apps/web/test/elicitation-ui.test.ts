import type { ElicitationPrompt } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ElicitationPromptView } from '../src/components/elicitation-prompts'
import { draftContent, elicitationsFromFrame, initialDraft } from '../src/lib/elicitation-ui'

const render = (prompt: ElicitationPrompt) =>
	renderToStaticMarkup(createElement(ElicitationPromptView, { prompt, onAnswer: () => {} }))

const base = { id: '1', server: 'github', expiresAt: 0 }

describe('ElicitationPromptView', () => {
	it('renders a form with server text escaped', () => {
		const html = render({
			...base,
			mode: 'form',
			message: '<img src=x>',
			fields: [{ key: 'name', label: 'Name', type: 'text', required: true }],
		})
		expect(html).toContain('github is asking')
		expect(html).toContain('&lt;img src=x&gt;')
		expect(html).toContain('Name')
		expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Send</)
		expect(html).toContain('Decline')
	})

	it('names the host a link prompt opens', () => {
		const html = render({
			...base,
			mode: 'url',
			message: 'Sign up',
			url: 'https://example.com/a',
		})
		expect(html).toContain('<strong>example.com</strong>')
		expect(html).toContain('Open page')
	})
})

describe('draftContent', () => {
	const fields = [
		{ key: 'n', label: 'N', type: 'integer' as const, required: true, default: 2 },
		{ key: 'note', label: 'Note', type: 'text' as const, required: false },
		{ key: 'ok', label: 'Ok', type: 'boolean' as const, required: true },
		{ key: 'tags', label: 'Tags', type: 'multiselect' as const, required: false, options: [] },
	]

	it('converts numbers, keeps required booleans, and leaves out empty optional inputs', () => {
		expect(draftContent(fields, { ...initialDraft(fields), note: '' })).toEqual({
			n: 2,
			ok: false,
		})
	})
})

describe('elicitationsFromFrame', () => {
	it('reads only the waiting-list frame', () => {
		expect(elicitationsFromFrame('{"type":"hare_elicitations","pending":[]}')).toEqual([])
		expect(elicitationsFromFrame('{"type":"other","pending":[]}')).toBeNull()
		expect(elicitationsFromFrame('hare_elicitations')).toBeNull()
	})
})
