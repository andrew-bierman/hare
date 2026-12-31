// What a tool call is doing, in words for someone who has never heard of a tool. The technical name, input
// and output are one step further in, behind "Details".

interface Phrases {
	doing: string
	done: string
	/** Completes "Can I …?". */
	ask: string
}

const phrases = (doing: string, done: string, ask: string): Phrases => ({ doing, done, ask })

const BUILTINS: Record<string, Phrases> = {
	web_search: phrases('Searching the web', 'Searched the web', 'search the web'),
	web_fetch: phrases('Reading a web page', 'Read a web page', 'read a web page'),
	execute: phrases('Working it out', 'Worked it out', 'run some code to work this out'),
	browser: phrases('Using a browser', 'Used a browser', 'use a browser'),
	schedule_reminder: phrases('Setting a reminder', 'Set a reminder', 'set a reminder'),
	list_reminders: phrases('Checking reminders', 'Checked reminders', 'check your reminders'),
	cancel_reminder: phrases('Cancelling a reminder', 'Cancelled a reminder', 'cancel a reminder'),
	search_history: phrases(
		'Looking back through our chat',
		'Looked back through our chat',
		'look back through our chat',
	),
	save_skill: phrases('Saving a skill', 'Saved a skill', 'save this as a skill'),
	list_skills: phrases('Checking saved skills', 'Checked saved skills', 'check saved skills'),
	archive_skill: phrases('Putting a skill away', 'Put a skill away', 'put a skill away'),
	hare_settings: phrases('Checking my settings', 'Checked my settings', 'check my settings'),
	hare_change_settings: phrases(
		'Changing my settings',
		'Changed my settings',
		'change my own settings',
	),
	delegate: phrases('Asking a helper', 'Asked a helper', 'ask a helper'),
	read: phrases('Reading a file', 'Read a file', 'read a file'),
	list: phrases('Looking through files', 'Looked through files', 'look through files'),
	find: phrases('Looking through files', 'Looked through files', 'look through files'),
	grep: phrases('Looking through files', 'Looked through files', 'look through files'),
	write: phrases('Writing a file', 'Wrote a file', 'write a file'),
	edit: phrases('Editing a file', 'Edited a file', 'edit a file'),
	delete: phrases('Deleting a file', 'Deleted a file', 'delete a file'),
}

/** `title` is the tool's readable name, used for connected apps and anything not listed. */
export function plainActivity({ name, title }: { name: string; title: string }): Phrases {
	const known = BUILTINS[name] ?? (name.startsWith('browser_') ? BUILTINS.browser : undefined)
	return known ?? phrases(`Using ${title}`, `Used ${title}`, `use ${title}`)
}

/** One line for a finished run of steps: the first two things done, and how many more. */
export function doneLine(done: readonly string[]): string {
	const unique = [...new Set(done)]
	const [first, second, ...rest] = unique
	if (!first) return 'Thought it through'
	const shown = second ? `${first}, ${second[0]?.toLowerCase()}${second.slice(1)}` : first
	return rest.length > 0 ? `${shown} and more` : shown
}
