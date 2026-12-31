// What an agent asks to change about itself, in full, for the approval card: a member must see the whole new
// text of an instruction before allowing it, not a one-line summary.
import { SELF_SETTINGS_WRITE_TOOL } from '@hare/definition'

export function settingsChangePreview(call: {
	name: string
	input: unknown
}): { setting: string; value: string }[] | null {
	if (call.name !== SELF_SETTINGS_WRITE_TOOL || !call.input || typeof call.input !== 'object')
		return null
	const { changes, restoreVersion } = call.input as { changes?: unknown; restoreVersion?: unknown }
	if (Array.isArray(changes))
		return changes.map((change: { path?: unknown; value?: unknown } | null) => ({
			setting: String(change?.path ?? '?'),
			value:
				change?.value === undefined
					? 'Back to its default'
					: typeof change.value === 'string'
						? change.value
						: JSON.stringify(change.value, null, 2),
		}))
	return typeof restoreVersion === 'number'
		? [{ setting: 'Restore', value: `Version ${restoreVersion}` }]
		: null
}
