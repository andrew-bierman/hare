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

/** Formats a completed assistant reply into a concise screen-reader status without duplicating message text in the DOM. */
export function formatCompletedReplyAnnouncement(agentName: string, text: string): string {
	const name = agentName.trim() || 'Agent'
	const words = text.trim() ? text.trim().split(/\s+/).length : 0
	return words > 0
		? `${name} replied (${words} ${words === 1 ? 'word' : 'words'}).`
		: `${name} replied.`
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
		const name = next.agentName.trim() || 'Agent'
		return { announcement: `${name} hit an error.`, state: nextState }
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
