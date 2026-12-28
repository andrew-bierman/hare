import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PausedCodeRunView } from '../src/components/paused-code-run'

const action = {
	executionId: 'exec_1',
	seq: 0,
	connector: 'tools',
	method: 'web_search',
	args: { query: 'hare' },
}

const render = (props: Partial<Parameters<typeof PausedCodeRunView>[0]> = {}) =>
	renderToStaticMarkup(
		createElement(PausedCodeRunView, {
			loading: false,
			deciding: false,
			onApprove: () => undefined,
			onDeny: () => undefined,
			onRetry: () => undefined,
			...props,
		}),
	)

describe('PausedCodeRunView', () => {
	it('names the tool the code wants to call and shows its arguments', () => {
		const html = render({ action })
		expect(html).toContain('Allow this code to run web search?')
		expect(html).toContain('hare')
		expect(html).toContain('Approve')
		expect(html).toContain('Deny')
	})

	it('offers no decision until the action is loaded, or once it was decided elsewhere', () => {
		for (const html of [render({ loading: true }), render(), render({ error: 'Offline' })]) {
			expect(html).not.toContain('Approve')
			expect(html).not.toContain('Deny')
		}
		expect(render()).toContain('no longer waiting')
		expect(render({ error: 'Offline' })).toMatch(/Offline.*Try again/)
	})

	it('disables both buttons while a decision is being applied', () => {
		expect(render({ action, deciding: true }).match(/disabled=""/g)).toHaveLength(2)
	})
})
