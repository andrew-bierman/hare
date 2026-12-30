// Pure UX helpers for ChatComposer draft stats, slash-skill hints, and ConnectionBadge presentation.
import type { ConnectionStatus } from '@/lib/chat-view'

export interface ComposerDraftStats {
	readonly chars: number
	readonly lines: number
	readonly estimatedTokens: number
	/** Only show subtle metrics once the draft is multiline or long enough to benefit from a readout. */
	readonly showIndicator: boolean
}

const DRAFT_INDICATOR_MIN_CHARS = 200

/** Computes lightweight character, line, and ~token metrics for the chat composer draft. */
export function summarizeComposerDraft(input: string): ComposerDraftStats {
	const chars = input.length
	if (chars === 0) {
		return { chars: 0, lines: 0, estimatedTokens: 0, showIndicator: false }
	}
	let lines = 1
	for (let i = 0; i < chars; i++) {
		if (input.charCodeAt(i) === 10) lines += 1
	}
	const trimmedLen = input.trim().length
	const estimatedTokens = trimmedLen === 0 ? 0 : Math.max(1, Math.ceil(trimmedLen / 4))
	return {
		chars,
		lines,
		estimatedTokens,
		showIndicator: lines >= 2 || chars >= DRAFT_INDICATOR_MIN_CHARS,
	}
}

/** Formats a concise heading label for the saved-skills slash menu. */
export function formatSlashMenuHeading(matchCount: number): string {
	return matchCount === 1
		? 'Skills (1 match) · type /slug or choose one'
		: `Skills (${matchCount} matches) · type /slug or choose one`
}

export interface ConnectionStatusPresentation {
	readonly label: string
	readonly showSpinner: boolean
	readonly dotClass: string
}

const STATUS_PRESENTATION: Record<ConnectionStatus, ConnectionStatusPresentation> = {
	connected: {
		label: 'Connected',
		showSpinner: false,
		dotClass: 'bg-emerald-500',
	},
	connecting: {
		label: 'Connecting',
		showSpinner: true,
		dotClass: 'bg-sky-500',
	},
	reconnecting: {
		label: 'Reconnecting',
		showSpinner: true,
		dotClass: 'bg-amber-500',
	},
	offline: {
		label: 'Offline',
		showSpinner: false,
		dotClass: 'bg-destructive',
	},
}

/** Maps live WebSocket connection status to consistent accessible copy and visual chrome. */
export function describeConnectionStatus(status: ConnectionStatus): ConnectionStatusPresentation {
	return STATUS_PRESENTATION[status]
}
