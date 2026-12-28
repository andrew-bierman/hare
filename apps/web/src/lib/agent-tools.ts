import type { ToolApprovalGroup } from '@hare/definition'

/** The switchable tool groups in display order. */
export const TOOL_GROUPS: ReadonlyArray<readonly [ToolApprovalGroup, string, string]> = [
	['webSearch', 'Web search', 'Search the web. Each search is charged.'],
	['webFetch', 'Web fetch', 'Read a web page.'],
	['reminders', 'Reminders', 'Schedule a message for later.'],
	['historySearch', 'History search', 'Search this thread, including compacted messages.'],
	['workspace', 'Workspace', 'Read and write files in a per-thread workspace.'],
	[
		'codeExecution',
		'Code execution',
		'Run code the model writes in a sandbox with no network. The code can call the other tools here and MCP tools, but not Workspace, Browser, or sub-agents; tools set to Ask still wait for approval.',
	],
	['browser', 'Browser', 'Drive a real browser: open pages, click, type, and read what loads.'],
]
