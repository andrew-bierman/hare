const MAX_ANNOUNCEMENT_CHARS = 240

export interface ChatAnnouncementState {
	streamingReplyId: string | null
	shownError: string | undefined
}

export interface ChatAnnouncementSnapshot {
	streamingReplyId: string | null
	lastAssistantMessage: { id: string; text: string } | null
	shownError: string | undefined
	agentName: string
}

/** Formats a completed assistant reply into a concise screen-reader announcement. */
export function formatCompletedReplyAnnouncement(agentName: string, text: string): string {
	const name = agentName.trim() || 'Agent'
	const normalized = text.replace(/\s+/g, ' ').trim()
	if (!normalized) return `${name} replied.`
	if (normalized.length <= MAX_ANNOUNCEMENT_CHARS) return `${name}: ${normalized}`
	return `${name}: ${normalized.slice(0, MAX_ANNOUNCEMENT_CHARS - 1).trimEnd()}…`
}

/** Computes the next polite live-region announcement when a streamed reply finishes or a new error surfaces. */
export function deriveNextChatAnnouncement(
	prev: ChatAnnouncementState,
	next: ChatAnnouncementSnapshot,
): { announcement: string | null; state: ChatAnnouncementState } {
	const nextState: ChatAnnouncementState = {
		streamingReplyId: next.streamingReplyId,
		shownError: next.shownError,
	}

	if (next.shownError && next.shownError !== prev.shownError) {
		return { announcement: `Error: ${next.shownError}`, state: nextState }
	}

	if (
		prev.streamingReplyId !== null &&
		next.streamingReplyId === null &&
		next.lastAssistantMessage?.id === prev.streamingReplyId
	) {
		return {
			announcement: formatCompletedReplyAnnouncement(
				next.agentName,
				next.lastAssistantMessage.text,
			),
			state: nextState,
		}
	}

	return { announcement: null, state: nextState }
}
