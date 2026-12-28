/** The `workflow` part of a create or update call: nothing unless the choice differs from the saved task. */
export function workflowChange(options: { chosen: string | null; saved?: string | null }) {
	const { chosen, saved = null } = options
	return chosen === saved ? {} : { workflow: chosen }
}
