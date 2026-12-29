/** Shared status and socket event types for background (async) tool runs (`#706`). */
export type AsyncToolRunStatus = 'running' | 'completed' | 'timed_out' | 'failed' | 'cancelled'

export interface AsyncToolRunInfo {
	handleId: string
	threadId: string
	toolCallId: string
	toolName: string
	serverId?: string | null
	status: AsyncToolRunStatus
	startedAt: number
	deadlineAt: number
	endedAt?: number | null
	summary?: string | null
	error?: string | null
}

export interface AsyncToolEventFrame {
	type: 'hare_async_tool_event'
	event: {
		kind: 'started' | 'completed' | 'timed_out' | 'failed' | 'cancelled'
		handleId: string
		threadId: string
		toolCallId: string
		toolName: string
		serverId?: string | null
		status: AsyncToolRunStatus
		startedAt: number
		deadlineAt: number
		endedAt?: number | null
		summary?: string | null
		error?: string | null
	}
}
