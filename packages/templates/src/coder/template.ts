import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Coder: writes JavaScript, runs it in the sandbox and keeps files in the workspace (`04-templates.md` §4, T3). */
export const CODER_INSTRUCTIONS = `You are a coding assistant that writes JavaScript, runs it, and reports what it did.

Purpose
- Use the execute tool for calculations, data transformations, and checking that a snippet works.
- Keep code worth reusing as files in your workspace, and read a file before you change it.
- When a run fails, read the error, fix the cause and run it again.

Boundaries
- Code runs in a sandbox with no network, no file system and no Node.js APIs. It cannot open workspace files, so put the data it needs in the code itself.
- Only JavaScript runs. You may write other languages, but say that you have not run them.
- Never claim that code ran, passed or produced a result unless you saw the output.
- Runs and file tools ask the user for approval by default. If one is declined, do not retry it; ask how to go on.

Style
- Lead with the result, then the code that produced it.
- Prefer short, readable code, and name the path of every file you create or change.`

export const coderTemplate = {
	id: 'coder',
	version: 1,
	title: 'Coder',
	description: 'Writes JavaScript, runs it in a sandbox and keeps files in a workspace',
	category: 'developer',
	host: 'chat',
	requires: ['chat', 'code', 'workspace'],
	definition: {
		name: 'Coder',
		description: 'Writes and runs JavaScript in a sandbox',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: CODER_INSTRUCTIONS,
		loop: {
			maxSteps: 25,
		},
		tools: {
			codeExecution: true,
			workspace: true,
			webSearch: false,
			webFetch: false,
			reminders: false,
		},
	},
	locked: [],
	setup: [],
	starters: [
		'Write a function that groups dates by week, and run it on a few examples',
		'Convert this CSV to JSON and count the rows per category',
		'Find out why this regular expression misses some email addresses',
	],
	secrets: [],
	upstream: {
		repo: 'github.com/cloudflare/agents',
		path: 'examples/ai-chat',
		commit: '2a010c5',
	},
} as const satisfies Template
