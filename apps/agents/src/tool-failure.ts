// What the Worker log says of a failed tool call, which can also be a result that reports an error.
import { isToolErrorResult } from './code-execution'
import { type DescribedError, ownMessage, textOf, withoutText } from './describe-error'
import { OUTCOME_UNKNOWN } from './tool-call-ledger'

/** Why a call was blocked when it could not be recorded first. */
export const NOT_RECORDED = 'Not run: the call could not be recorded first. Try again.'

type ToolFailure =
	| { kind: 'unknown tool' | 'refused input' | 'refused by Hare'; message: string }
	| ({ kind: 'error result' | 'code failed' | 'threw' } & DescribedError)

/** Describes a failed call for the log. `tool` is undefined when the name called is no tool: it is left out. */
export function describeToolFailure(tool: string | undefined, failure: unknown): ToolFailure {
	if (tool === undefined) return { kind: 'unknown tool', message: 'No such tool' }
	const text = textOf(failure)
	if (text === NOT_RECORDED || text === OUTCOME_UNKNOWN.error)
		return { kind: 'refused by Hare', message: text }
	const own = ownMessage(failure)
	if (own) return own
	const { isError } = Object(failure) as Record<string, unknown>
	return {
		kind: !isToolErrorResult(failure) ? 'threw' : isError === true ? 'error result' : 'code failed',
		...withoutText(failure),
	}
}
