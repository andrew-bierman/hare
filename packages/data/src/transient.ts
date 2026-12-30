// D1 fails some queries for reasons that pass on their own (a storage reset, a dropped connection, a
// short overload). Cloudflare lists these as safe to retry:
// https://developers.cloudflare.com/d1/observability/debug-d1/#error-list

/** Substrings of D1's retryable error messages. */
const TRANSIENT_D1_MESSAGES = [
	'Network connection lost',
	'storage caused object to be reset',
	'reset because its code was updated',
	'storage operation exceeded timeout',
	'Cannot resolve D1 DB due to transient issue',
	"Can't read from request stream because client disconnected",
	'D1 DB is overloaded',
] as const

const MAX_CAUSE_DEPTH = 5
const LOGGED_MESSAGE_LENGTH = 300

function causeChain(error: unknown): unknown[] {
	const chain: unknown[] = []
	let current = error
	while (current !== undefined && current !== null && chain.length < MAX_CAUSE_DEPTH) {
		chain.push(current)
		current = current instanceof Error ? current.cause : undefined
	}
	return chain
}

function messageOf(error: unknown): string {
	if (error instanceof Error) return error.message
	return typeof error === 'string' ? error : ''
}

/** Whether a failed query (Drizzle wraps D1's error as `cause`) failed for a reason D1 calls retryable. */
export function isTransientDbError(error: unknown): boolean {
	return causeChain(error).some((link) => {
		const message = messageOf(link)
		return TRANSIENT_D1_MESSAGES.some((known) => message.includes(known))
	})
}

/**
 * An error and its causes as one loggable value. Drizzle's message is `Failed query: <sql>\nparams: ...`;
 * only the first line is kept, so bound values (ids, emails, tokens) never reach the logs.
 */
export function describeError(error: unknown): { name: string; message: string }[] {
	return causeChain(error).map((link) => ({
		name: link instanceof Error ? link.name : typeof link,
		message: (messageOf(link).split('\n', 1)[0] ?? '').slice(0, LOGGED_MESSAGE_LENGTH),
	}))
}

/**
 * Runs `fn`, and again after a short pause when it fails with a transient D1 error. Only for work that is
 * safe to repeat: reads, or writes that set the same value each time.
 */
export async function retryTransient<T>(
	fn: () => Promise<T>,
	options: { retries?: number; baseDelayMs?: number } = {},
): Promise<T> {
	const { retries = 2, baseDelayMs = 50 } = options
	for (let attempt = 0; ; attempt++) {
		try {
			return await fn()
		} catch (error) {
			if (attempt >= retries || !isTransientDbError(error)) throw error
			await new Promise((resolve) => setTimeout(resolve, baseDelayMs * 3 ** attempt))
		}
	}
}
