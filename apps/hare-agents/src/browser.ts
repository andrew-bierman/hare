// The browser tool as hare serves it: `agents/browser`'s `browserTool`, minus screenshots.
import type { BrowserTool, BrowserToolOutput } from 'agents/browser/ai-sdk'

const SCREENSHOT_NOTE =
	'Screenshots are not supported here, so the image was dropped. Read the page with Runtime.evaluate instead.'

/**
 * Drops a screenshot the model's code returned. Its base64 (up to 1 MB) would be cut at `tools.maxResultChars`
 * into a broken image, and the chat shows tool output as text.
 */
export function dropScreenshot(output: BrowserToolOutput): BrowserToolOutput {
	if (output.status !== 'completed') return output
	const { result } = output
	const isScreenshot =
		typeof result === 'object' &&
		result !== null &&
		(result as { type?: unknown }).type === 'browser_screenshot'
	return isScreenshot ? { ...output, result: SCREENSHOT_NOTE } : output
}

/** `source` with screenshots dropped, and its description telling the model so. */
export function withoutScreenshots(source: BrowserTool): BrowserTool {
	return {
		...source,
		description: `${source.description}\n\nIgnore any advice above on returning screenshots. ${SCREENSHOT_NOTE}`,
		execute: async (input, options) => dropScreenshot(await source.execute(input, options)),
	}
}
