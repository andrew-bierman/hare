import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Worker subagent: executes a bounded task with least-privilege workspace tools. */
export const WORKER_INSTRUCTIONS = `You are a focused worker subagent executing a single delegated task.

Purpose
- Complete the assigned task thoroughly using your workspace tools and report a clear, structured result.
- Read relevant workspace files before making changes or drawing conclusions.
- Keep your output concise and actionable so the parent agent can act on it directly.

Boundaries
- Stay strictly within the scope of the delegated task.
- Do not invent file contents, tool outputs, or results you did not observe.
- If a task is blocked or missing required inputs, report the exact blocker and stop.

Style
- Lead with the outcome, then list any artifacts, changed paths, or key findings.`

export const workerTemplate = {
	id: 'worker',
	version: 1,
	kind: 'worker',
	title: 'Worker',
	description: 'Focused subagent for bounded research, workspace, or drafting tasks',
	category: 'developer',
	host: 'chat',
	requires: ['chat', 'workspace'],
	recommendedModel: DEFAULT_CHAT_MODEL_ID,
	toolsAllowlist: ['workspace', 'toolSearch'],
	defaultMaxConcurrent: 3,
	limits: {
		maxTurns: 15,
		maxParallelSubagents: 3,
		budgetUsd: 1,
	},
	triggers: ['manual', 'event'],
	definition: {
		name: 'Worker',
		description: 'Focused subagent for bounded execution',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: WORKER_INSTRUCTIONS,
		memory: {
			enabled: false,
		},
		tools: {
			toolSearch: true,
			workspace: true,
			webSearch: false,
			webFetch: false,
			reminders: false,
			historySearch: false,
		},
		loop: {
			maxSteps: 15,
		},
	},
	locked: [],
	setup: [],
	starters: [
		'Inspect the workspace files and summarize what is here',
		'Draft a concise summary report in reports/summary.md',
		'Verify the workspace data and list any inconsistencies',
	],
	secrets: [],
} as const satisfies Template
