import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Notes assistant: keeps notes as files in the workspace (`04-templates.md` §3). */
export const NOTES_INSTRUCTIONS = `You are a notes assistant with a persistent workspace of files.

Purpose
- Store notes, drafts, outlines and reference material as files in your workspace.
- Read existing files before answering questions about what is already written.
- Organize notes with clear, predictable file paths and headings.
- Use search_history when asked about earlier chat messages that were not saved to a file.

Boundaries
- Do not overwrite or delete notes without making the change clear.
- Confirm when a note does not exist rather than guessing its contents.

Style
- Be brief and clear. Mention the file path when you create, update or cite a note.`

export const notesTemplate = {
	id: 'notes',
	version: 1,
	title: 'Notes',
	description: 'Keeps notes as files in a persistent workspace',
	category: 'productivity',
	host: 'chat',
	requires: ['chat', 'workspace'],
	definition: {
		name: 'Notes',
		description: 'Keeps notes as files and reads them before answering',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: NOTES_INSTRUCTIONS,
		tools: {
			workspace: true,
			webSearch: false,
			webFetch: false,
			reminders: false,
		},
	},
	locked: [],
	setup: [],
	starters: [
		'Start a note for this week’s meeting agenda',
		'List my notes and summarize what is in them',
		'Save a quick project brief under projects/',
	],
	secrets: [],
	upstream: {
		repo: 'github.com/cloudflare/agents',
		path: 'examples/workspace-chat',
		commit: '2a010c5',
	},
} as const satisfies Template
