// Turn refusals from the ledger gate. The web chat reads these to show the real reason.
import { ACCOUNT_CLOSING_MESSAGE } from '@hare/kit/browser'

export type RefusalCode =
	| 'account_closing'
	| 'org_suspended'
	| 'agent_suspended'
	| 'agent_archived'
	| 'no_balance'
	| 'org_cap'
	| 'agent_cap'

export interface Refusal {
	code: RefusalCode
	/** Fallback text for a client that does not know the code. */
	message: string
}

export const REFUSALS: Record<RefusalCode, string> = {
	account_closing: ACCOUNT_CLOSING_MESSAGE,
	org_suspended: 'This organization is suspended.',
	agent_suspended: 'This agent is paused.',
	agent_archived: 'This agent is archived.',
	no_balance: 'Out of credits: add credits to keep chatting.',
	org_cap: "The organization's daily spend cap is reached. It resets at midnight.",
	agent_cap: "This agent's daily spend cap is reached. It resets at midnight.",
}

/** The refusal a turn error message carries, if it is one. */
export function refusalFromMessage(message: string | undefined): RefusalCode | null {
	if (!message) return null
	const hit = Object.entries(REFUSALS).find(([, text]) => message.includes(text))
	return hit ? (hit[0] as RefusalCode) : null
}
