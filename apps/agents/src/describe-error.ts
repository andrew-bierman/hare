// What the Worker log may say of an error. Its text often repeats what a person typed or fetched, and Hare holds
// other people's chats, so a message is logged only when its author is known: Hare, or the schema checks.
// Anything else is described, not quoted. Every `console` call goes through here; lint refuses a bare error.
import { SubrequestBudgetError } from '@hare/kit'
import { InvalidToolInputError, JSONParseError, TypeValidationError } from 'ai'
import { z } from 'zod'
import { AgentUnavailableError } from './hare-chat-errors'

const MAX_MESSAGE_CHARS = 500

/** Whoever makes an error also names it, so only these names are logged: the runtime's, Hare's and its libraries'. */
const KNOWN_NAMES = new Set([
	// JavaScript and the Workers runtime
	...['Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError'],
	...['TypeError', 'URIError', 'AbortError', 'DataCloneError', 'DataError', 'InvalidAccessError'],
	...['InvalidStateError', 'NetworkError', 'NonRetryableError', 'NotSupportedError'],
	...['OperationError', 'QuotaExceededError', 'TimeoutError'],
	// Hare
	...['AgentUnavailableError', 'BaseUrlError', 'ByokError', 'ByokKeyError', 'LockedOverrideError'],
	...['SkillAgentNotFoundError', 'SkillLimitError', 'SkillValidationError', 'SpendRefusedError'],
	...['SubrequestBudgetError', 'WorkflowStepError'],
	// The AI SDK
	...[
		'AI_APICallError',
		'AI_DownloadError',
		'AI_EmptyResponseBodyError',
		'AI_InvalidArgumentError',
	],
	...['AI_InvalidPromptError', 'AI_InvalidResponseDataError', 'AI_InvalidToolInputError'],
	...[
		'AI_JSONParseError',
		'AI_LoadAPIKeyError',
		'AI_LoadSettingError',
		'AI_NoContentGeneratedError',
	],
	...['AI_NoOutputGeneratedError', 'AI_NoSuchModelError', 'AI_NoSuchToolError', 'AI_RetryError'],
	...['AI_TypeValidationError', 'AI_UnsupportedFunctionalityError'],
	// The Agents SDK, MCP, Drizzle and Zod
	...['AgentConnectionError', 'ChatStreamStalledError', 'CloudflareAIError', 'ModelStreamError'],
	...['MCPConnectionNotFoundError', 'SqlError', 'StreamStalledError', 'VoiceProviderError'],
	...['McpError', 'OAuthError', 'ProtocolError', 'SdkError', 'SdkHttpError', 'UnauthorizedError'],
	...['DrizzleError', 'DrizzleQueryError', 'ZodError'],
])

/** An error's class, when it is one Hare knows. */
export function knownErrorName(error: unknown): string | undefined {
	return error instanceof Error && KNOWN_NAMES.has(error.name) ? error.name : undefined
}

/** An error described without its text. */
export interface DescribedError {
	error?: string
	/** The error's number, such as an HTTP status, when it has one. */
	code?: number
	messageLength: number
}

/** The checks' own words. Two kinds can quote the input: the keys it should not have, and a tool's own check. */
const issueText = ({ code, message }: z.core.$ZodIssue) =>
	code === 'unrecognized_keys' || code === 'custom' ? code : message

/** The message of an error Hare or the schema checks wrote, without any input it quotes. */
export function ownMessage(
	failure: unknown,
): { kind: 'refused input' | 'refused by Hare'; message: string } | undefined {
	if (failure instanceof SubrequestBudgetError) {
		const message = `Subrequest budget exhausted (${failure.used} of ${failure.limit} used)`
		return { kind: 'refused by Hare', message }
	}
	if (failure instanceof AgentUnavailableError)
		return { kind: 'refused by Hare', message: failure.message }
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

/** The text of a failure, whatever its shape. Only its length may be logged. */
export function textOf(failure: unknown): string {
	const { message, error, content } = Object(failure) as Record<string, unknown>
	const [first] = (Array.isArray(content) ? content : []) as Array<{ text?: unknown } | undefined>
	const said = [failure, message, error, first?.text].find((s) => typeof s === 'string')
	return typeof said === 'string' ? said : ''
}

/** An error's known name, number and message length. */
export function withoutText(failure: unknown): DescribedError {
	const { code, status, statusCode } = Object(failure) as Record<string, unknown>
	const number = [code, status, statusCode].find((n) => typeof n === 'number')
	const error = knownErrorName(failure)
	return {
		...(error !== undefined && { error }),
		...(typeof number === 'number' && { code: number }),
		messageLength: textOf(failure).length,
	}
}

/** Describes any caught error for the log, quoting its message only when Hare or the schema checks wrote it. */
export function describeError(error: unknown): DescribedError & { message?: string } {
	const own = ownMessage(error)
	return { ...withoutText(error), ...(own && { message: own.message }) }
}
