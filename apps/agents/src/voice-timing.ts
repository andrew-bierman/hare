/** A pause this long before the voice answers stops feeling like a conversation. */
const SLOW_MS = 2_000

/** Logs which stage of a call kept the caller waiting; `ms` is null when it never produced anything. */
export function warnIfSlow(
	stage: 'live reply' | 'first text' | 'speech',
	details: { model: string; ms: number | null } & Record<string, unknown>,
): void {
	if (details.ms === null || details.ms > SLOW_MS) console.warn(`Slow voice ${stage}`, details)
}
