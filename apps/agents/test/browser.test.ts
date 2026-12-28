import type { BrowserTool, BrowserToolOutput } from 'agents/browser/ai-sdk'
import { describe, expect, it } from 'vitest'
import { dropScreenshot, withoutScreenshots } from '../src/browser'

const screenshot: BrowserToolOutput = {
	status: 'completed',
	executionId: 'run-1',
	result: { type: 'browser_screenshot', mediaType: 'image/png', data: 'aGFyZQ==' },
	logs: ['captured'],
	notice: 'The browser was restarted.',
}

describe('dropScreenshot', () => {
	it('replaces a returned screenshot with a note and keeps the rest of the output', () => {
		const output = dropScreenshot(screenshot)
		expect(JSON.stringify(output)).not.toContain('aGFyZQ==')
		expect(output).toMatchObject({
			status: 'completed',
			result: expect.stringContaining('Screenshots are not supported'),
			logs: ['captured'],
			notice: 'The browser was restarted.',
		})
	})

	it('leaves other results and errors alone', () => {
		const outputs: BrowserToolOutput[] = [
			{ status: 'completed', executionId: 'a', result: { title: 'Hare' } },
			{ status: 'completed', executionId: 'b', result: null },
			{ status: 'error', executionId: 'c', error: 'Timed out' },
		]
		for (const output of outputs) expect(dropScreenshot(output)).toBe(output)
	})
})

describe('withoutScreenshots', () => {
	it('tells the model and filters what the tool returns', async () => {
		const source = {
			description: 'Drive a browser.',
			execute: async () => screenshot,
		} as unknown as BrowserTool
		const wrapped = withoutScreenshots(source)
		expect(wrapped.description).toMatch(/^Drive a browser\.[\s\S]*Screenshots are not supported/)
		expect(await wrapped.execute({ code: 'shoot()' }, {})).toEqual(dropScreenshot(screenshot))
	})
})
