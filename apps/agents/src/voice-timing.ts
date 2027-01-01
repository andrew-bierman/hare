/** A pause this long before the voice answers stops feeling like a conversation. */
const SLOW_MS = 2_000

/** Logs which stage of a call kept the caller waiting; `ms` is null when it never produced anything. */
export function warnIfSlow(
	stage: 'live reply' | 'first text' | 'speech',
	details: { model: string; ms: number | null } & Record<string, unknown>,
): void {
	if (details.ms === null || details.ms > SLOW_MS) console.warn(`Slow voice ${stage}`, details)
}

const STALL_CHECK_MS = 1_000
/** About as long as queued requests wait before the runtime refuses them as overloaded (#1272). */
const STALL_MS = 3_000

/**
 * Logs when nothing ran in the object for a while during a call (#1272): its timers stop along with it, so the
 * check comes late. A tool that merely hangs leaves the timers running and logs nothing. Returns a stop function.
 */
export function watchForStalls(model: string): () => void {
	let last = Date.now()
	const check = () => {
		const now = Date.now()
		if (now - last > STALL_CHECK_MS + STALL_MS) {
			console.warn('Voice call stalled', {
				model,
				ms: now - last,
				since: new Date(last).toISOString(),
			})
		}
		last = now
	}
	const timer = setInterval(check, STALL_CHECK_MS)
	return () => {
		clearInterval(timer)
		// A caller dropped by the stall can end the call before the late check runs.
		check()
	}
}
