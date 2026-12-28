// What starts a workflow besides a member: the agent's inbound webhook and its scheduled tasks.
import { WORKFLOW_LIMITS } from '@hare/definition'
import { formatEventPrompt } from '@hare/kit'
import { truncateText } from './template'

const EVENT_END = '\n</webhook_event>'
const CUT_NOTICE = '\nThe payload above was cut because it is longer than a workflow input may be.'

/** A webhook event as workflow input: marked as untrusted, and cut inside its envelope when it is too long. */
export function eventInput(event: { webhookId: string; timestamp: number; body: string }): string {
	const { webhookId, timestamp, body } = event
	// Formatted before it is cut, so a secret is redacted whole.
	const input = formatEventPrompt({ webhookId, timestamp, body })
	if (input.length <= WORKFLOW_LIMITS.inputChars) return input
	const end = `${EVENT_END}${CUT_NOTICE}`
	return truncateText({ text: input, limit: WORKFLOW_LIMITS.inputChars - end.length }) + end
}
