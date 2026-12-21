import emojiRegex from 'emoji-regex'
import removeMarkdown from 'remove-markdown'

/**
 * The callbacks of a streaming turn, as Think's `StreamCallback` declares them;
 * spelled out here so the kit does not depend on Think.
 */
export interface TurnStreamCallback {
	onStart(info: { requestId: string }): void | Promise<void>
	onEvent(json: string): void | Promise<void>
	onDone(): void | Promise<void>
	onError(error: string): void | Promise<void>
	onInterrupted?(): void | Promise<void>
}

/**
 * Voice helpers ported from Tern `src/agent/voice-bridge.ts`: the spoken-turn
 * instructions, a text stream over a turn that ends on barge-in, and
 * `speakable` for markdown-free speech.
 */

/**
 * Added to the system prompt of a spoken turn only. The reply is heard, not
 * read; anything worth reading stays in the chat thread the user can open.
 */
export const VOICE_TURN_INSTRUCTIONS =
	'This turn is a voice call: your reply is spoken aloud. Answer in a few short, plain sentences, as you would say them. Use no markdown, lists, tables, code, links or emoji. If the answer needs any of those, say so briefly and offer to put the details in the chat instead.'

const EMOJI = emojiRegex()

/**
 * Runs one turn through a streaming turn API and returns its reply text as it
 * streams, for the voice pipeline to speak.
 *
 * The iterable ends when the turn finishes, including when it is aborted
 * (Think resolves a caller-cancelled turn without a terminal callback), and
 * throws if the turn reports an error.
 */
export function streamTurnText(
	run: (callback: TurnStreamCallback) => Promise<void>,
): AsyncIterable<string> {
	const queue: string[] = []
	let finished = false
	let failure: Error | undefined
	let wake: (() => void) | undefined

	const notify = () => {
		const resolve = wake
		wake = undefined
		resolve?.()
	}
	const finish = (error?: Error) => {
		if (finished) return
		finished = true
		failure = error
		notify()
	}

	run({
		onStart() {
			// Nothing to speak until text arrives.
		},
		onEvent(json) {
			if (finished) return
			const chunk = JSON.parse(json) as { type?: string; delta?: unknown }
			if (chunk.type === 'text-delta' && typeof chunk.delta === 'string') {
				queue.push(chunk.delta)
				notify()
			}
		},
		onDone() {
			finish()
		},
		onError(error) {
			finish(new Error(error))
		},
		onInterrupted() {
			finish()
		},
	}).then(
		() => finish(),
		(error: unknown) => finish(error instanceof Error ? error : new Error(String(error))),
	)

	return {
		async *[Symbol.asyncIterator]() {
			while (true) {
				if (queue.length > 0) {
					yield queue.shift() as string
					continue
				}
				if (finished) {
					if (failure) throw failure
					return
				}
				await new Promise<void>((resolve) => {
					wake = resolve
				})
			}
		},
	}
}

/**
 * Turns one chunk of a markdown reply into text worth speaking, using
 * remove-markdown, then says "link" for bare URLs and drops table pipes and
 * emoji. Returns null when nothing speakable is left.
 */
export function speakable(text: string): string | null {
	const spoken = removeMarkdown(text, { gfm: true, useImgAltText: true })
		.replace(EMOJI, '')
		.replace(/https?:\/\/\S+/g, 'link')
		.replace(/^\s*:?-{3,}.*$/gm, '')
		.replace(/\s*\|\s*/g, ', ')
		.replace(/^[,\s]+|[,\s]+$/gm, '')
		.replace(/[ \t]+/g, ' ')
		.trim()
	return /[\p{L}\p{N}]/u.test(spoken) ? spoken : null
}
