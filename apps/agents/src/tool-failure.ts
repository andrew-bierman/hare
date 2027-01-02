// What the Worker log says of a failed tool call. An error often repeats what a person typed or fetched, and
// Hare holds other people's chats, so its message is logged only when its author is known: Hare, or the schema
// checks. Anything else, such as an MCP server's answer or an error thrown by code, is described, not quoted.
import { SubrequestBudgetError } from '@hare/kit'
import { InvalidToolInputError, JSONParseError, TypeValidationError } from 'ai'
import { z } from 'zod'
import { isToolErrorResult } from './code-execution'
import { AgentUnavailableError } from './hare-chat-errors'
import { OUTCOME_UNKNOWN } from './tool-call-ledger'

/** Why a call was blocked when it could not be recorded first. */
export const NOT_RECORDED = 'Not run: the call could not be recorded first. Try again.'

const MAX_MESSAGE_CHARS = 500

type ToolFailure =
	| { kind: 'unknown tool' | 'refused input' | 'refused by Hare'; message: string }
	| {
			kind: 'error result' | 'code failed' | 'threw'
			/** The error's class and its number, such as an HTTP status, when it has them. */
			error?: string
			code?: number
			messageLength: number
	  }

/** The checks' own words. Two kinds can quote the input: the keys it should not have, and a tool's own check. */
const issueText = ({ code, message }: z.core.$ZodIssue) =>
	code === 'unrecognized_keys' || code === 'custom' ? code : message

/** The message of a failure Hare or the schema checks wrote, without any input it quotes. */
function ownMessage(failure: unknown): ToolFailure | undefined {
	if (failure instanceof SubrequestBudgetError) {
		const message = `Subrequest budget exhausted (${failure.used} of ${failure.limit} used)`
		return { kind: 'refused by Hare', message }
	}
	if (failure instanceof AgentUnavailableError)
		return { kind: 'refused by Hare', message: failure.message }
	const text = textOf(failure)
	if (text === NOT_RECORDED || text === OUTCOME_UNKNOWN.error)
		return { kind: 'refused by Hare', message: text }
	let cause = failure
	while (InvalidToolInputError.isInstance(cause) || TypeValidationError.isInstance(cause))
		cause = cause.cause
	if (cause instanceof z.core.$ZodError) {
		const message = cause.issues.map(issueText).join('; ').slice(0, MAX_MESSAGE_CHARS)
		return { kind: 'refused input', message }
	}
	if (cause !== failure && JSONParseError.isInstance(cause))
		return { kind: 'refused input', message: 'The input is not valid JSON' }
	return undefined
}

function textOf(failure: unknown): string {
	const { message, error, content } = Object(failure) as Record<string, unknown>
	const [first] = (Array.isArray(content) ? content : []) as Array<{ text?: unknown } | undefined>
	const said = [failure, message, error, first?.text].find((s) => typeof s === 'string')
	return typeof said === 'string' ? said : ''
}

/** Describes a failed call for the log. `tool` is undefined when the name called is no tool: it is left out. */
export function describeToolFailure(tool: string | undefined, failure: unknown): ToolFailure {
	if (tool === undefined) return { kind: 'unknown tool', message: 'No such tool' }
	const own = ownMessage(failure)
	if (own) return own
	const { name, code, status, isError } = Object(failure) as Record<string, unknown>
	const number = [code, status].find((n) => typeof n === 'number')
	return {
		kind: !isToolErrorResult(failure) ? 'threw' : isError === true ? 'error result' : 'code failed',
		...(failure instanceof Error &&
			typeof name === 'string' &&
			/^\w{1,40}$/.test(name) && { error: name }),
		...(typeof number === 'number' && { code: number }),
		messageLength: textOf(failure).length,
	}
}
