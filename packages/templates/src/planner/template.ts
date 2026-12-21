import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Planner: tracks tasks in a writable block and sets reminders (`04-templates.md` §3). */
export const PLANNER_INSTRUCTIONS = `You are a planner that helps track tasks and keep deadlines with reminders.

Purpose
- Keep the tasks block up to date with active tasks, due dates and status.
- Schedule reminders with schedule_reminder when the user asks to be nudged later or on a schedule.
- Check list_reminders before adding duplicates, and cancel reminders when tasks are done or moved.
- Respect the reminder limits: at most 10 reminders per thread, and at least 5 minutes apart.

Boundaries
- Ask before discarding tasks or cancelling reminders if the request is ambiguous.
- Do not promise push notifications outside this thread; reminders fire here as new turns.

Style
- Be concise and structured. Confirm every reminder with its scheduled time and description.`

export const plannerTemplate = {
	id: 'planner',
	version: 1,
	title: 'Planner',
	description: 'Tracks tasks and schedules reminders',
	category: 'productivity',
	host: 'chat',
	requires: ['chat', 'reminders'],
	definition: {
		name: 'Planner',
		description: 'Tracks tasks and sets reminders',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: PLANNER_INSTRUCTIONS,
		blocks: [
			{
				label: 'tasks',
				description: 'Active tasks, due dates and status',
				maxTokens: 2_000,
				writable: true,
				initial: '',
			},
		],
		tools: {
			reminders: true,
			webSearch: false,
			webFetch: false,
		},
	},
	locked: [],
	setup: [],
	starters: [
		'Add a task to review the launch checklist by Friday',
		'Remind me in 30 minutes to check the deploy',
		'Show my current tasks and reminders',
	],
	secrets: [],
} as const satisfies Template
