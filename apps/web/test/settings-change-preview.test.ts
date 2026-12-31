import { expect, it } from 'vitest'
import { settingsChangePreview } from '../src/lib/settings-change-preview'

const preview = (input: unknown, name = 'hare_change_settings') =>
	settingsChangePreview({ name, input })

it('shows a member the whole of what the agent wants to change', () => {
	const text = `Be kind.\n${'x'.repeat(5000)}`
	expect(
		preview({
			changes: [
				{ path: 'instructions', value: text },
				{ path: 'tools.webSearch', value: false },
				{ path: 'model.sampling.temperature' },
			],
		}),
	).toEqual([
		{ setting: 'instructions', value: text },
		{ setting: 'tools.webSearch', value: 'false' },
		{ setting: 'model.sampling.temperature', value: 'Back to its default' },
	])
	expect(preview({ restoreVersion: 3 })).toEqual([{ setting: 'Restore', value: 'Version 3' }])
})

it('leaves every other call, and one still streaming, to the usual summary', () => {
	expect(preview({ changes: [] }, 'web_search')).toBeNull()
	expect(preview(undefined)).toBeNull()
	expect(preview({})).toBeNull()
})
