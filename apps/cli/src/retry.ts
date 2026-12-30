import { CliError } from './errors'
import type { Io } from './io'

/** No answer came back, so nobody knows whether the server acted. Asking again is safe for a read or a keyed call. */
export class UnansweredError extends CliError {}

/** Raised when a call may have reached the server although no answer came back in the time it was given. */
export class TimedOutError extends UnansweredError {}

/** Two minutes in all: long enough for a deploy, a dropped VPN or a laptop waking up. */
const DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000, 30_000, 30_000]
/** A connection that held this long was working, so losing it starts a new outage. */
const HELD_MS = 60_000

/** Repeats a call that went unanswered. Only for reads and for calls that carry an idempotency key. */
export async function untilAnswered<T>(options: {
	io: Pick<Io, 'note' | 'sleep'>
	call: () => Promise<T>
	/** When to stop trying, as a timestamp. */
	deadline?: number
}): Promise<T> {
	const { io, call, deadline = Number.POSITIVE_INFINITY } = options
	for (let failures = 0; ; failures++) {
		const started = Date.now()
		try {
			return await call()
		} catch (error) {
			if (!(error instanceof UnansweredError)) throw error
			const held = !(error instanceof TimedOutError) && Date.now() - started >= HELD_MS
			if (held) failures = 0
			const delay = DELAYS_MS[failures]
			if (delay === undefined || Date.now() + delay >= deadline) throw error
			if (failures === 0) io.note(`${error.message} Trying again.`)
			await io.sleep(delay)
		}
	}
}
