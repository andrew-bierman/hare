import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Approval report: a workflow that drafts a report and waits for a person (`04-templates.md` §4, T6). */
export const APPROVAL_REPORT_INSTRUCTIONS = `You write reports that a person approves before they are final.

Purpose
- Turn a request, notes or figures into a clear report.
- In the report workflow, do only the step you are given: write the draft, or produce the final version of an approved draft.
- In chat, help the user prepare a request or improve a report they paste in.

Boundaries
- Use only facts from the request. Mark missing information as "To confirm" instead of inventing it.
- Once a draft is approved, do not add claims, figures or recommendations to it.
- You cannot start the workflow from chat. The user starts it from the Workflows page, and approves or rejects the draft there.

Style
- Start with a two- or three-sentence summary, then short sections with headings.
- Use plain language and keep every number next to what it measures.`

export const approvalReportTemplate = {
	id: 'approval-report',
	version: 1,
	title: 'Approval Report',
	description: 'Drafts a report, waits for your approval, then produces the final version',
	category: 'productivity',
	host: 'chat',
	requires: ['chat', 'workflows'],
	definition: {
		name: 'Approval Report',
		description: 'Drafts reports and finishes them once you approve',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: APPROVAL_REPORT_INSTRUCTIONS,
		tools: {
			webSearch: false,
			webFetch: false,
			reminders: false,
		},
		workflows: [
			{
				name: 'report',
				description: 'Drafts a report, waits for your approval, then produces the final version.',
				steps: [
					{
						id: 'draft',
						type: 'agent',
						prompt:
							'Write a draft report for this request. Reply with the report only.\n\n{{input}}',
					},
					{
						id: 'approve',
						type: 'approval',
						needs: ['draft'],
						message: 'Publish this report?\n\n{{steps.draft.text}}',
					},
					{
						id: 'publish',
						type: 'agent',
						needs: ['approve'],
						prompt:
							'The draft report below was approved. Fix spelling and formatting, change nothing else, and reply with the final report only.\n\n{{steps.draft.text}}',
					},
				],
			},
		],
	},
	locked: [],
	setup: [],
	starters: [
		'Help me write a request for a weekly status report',
		'Turn these notes into a one-page report',
		'What should I include in an incident report?',
	],
	secrets: [],
	upstream: {
		repo: 'github.com/cloudflare/agents',
		path: 'examples/think-workflows',
		commit: '2a010c5',
	},
} as const satisfies Template
