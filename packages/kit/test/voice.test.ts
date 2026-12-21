import { describe, expect, it } from 'vitest'
import { speakable, streamTurnText, VOICE_TURN_INSTRUCTIONS } from '../src/voice'

const chunk = (value: object) => JSON.stringify(value)

async function collect(iterable: AsyncIterable<string>) {
	const out: string[] = []
	for await (const text of iterable) out.push(text)
	return out
}

describe('streamTurnText', () => {
	it('yields only text deltas, in order, and ends when the turn is done', async () => {
		const text = streamTurnText(async (callback) => {
			await callback.onStart({ requestId: 'r' })
			await callback.onEvent(chunk({ type: 'start' }))
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'one ' }))
			await callback.onEvent(chunk({ type: 'tool-input-start', toolCallId: 'c' }))
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'two' }))
			await callback.onDone()
		})
		expect(await collect(text)).toEqual(['one ', 'two'])
	})

	it('ends without error when the turn is cancelled and resolves with no terminal call', async () => {
		const text = streamTurnText(async (callback) => {
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'partial' }))
		})
		expect(await collect(text)).toEqual(['partial'])
	})

	it('ends on barge-in even while the turn itself never settles', async () => {
		const text = streamTurnText(async (callback) => {
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'hello' }))
			await callback.onInterrupted?.()
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'ignored' }))
			await new Promise(() => {
				// The turn never settles on its own.
			})
		})
		expect(await collect(text)).toEqual(['hello'])
	})

	it("throws the turn's error after the text that streamed before it", async () => {
		const out: string[] = []
		const text = streamTurnText(async (callback) => {
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'so far' }))
			await callback.onError('model unavailable')
		})
		await expect(
			(async () => {
				for await (const t of text) out.push(t)
			})(),
		).rejects.toThrow('model unavailable')
		expect(out).toEqual(['so far'])
	})
})

describe('speakable', () => {
	it('speaks replies without markdown markers', () => {
		expect(speakable('**Done.** I saved *that* to memory.')).toBe('Done. I saved that to memory.')
		expect(speakable('## Next steps\n- Check `rex` sessions\n1. Push the fix')).toBe(
			'Next steps\nCheck rex sessions\nPush the fix',
		)
		expect(speakable('See [the PR](https://github.com/x/y/pull/1) or https://example.com/a')).toBe(
			'See the PR or link',
		)
	})

	it('keeps snake_case words intact', () => {
		expect(speakable('run set_context now')).toBe('run set_context now')
	})

	it('leaves emoji out of speech', () => {
		expect(speakable('Merged ✅ and deployed 🚀🎉')).toBe('Merged and deployed')
		expect(speakable('👍🏽')).toBeNull()
		expect(speakable('Step 1 of 3, #2 is next')).toBe('Step 1 of 3, #2 is next')
	})

	it('skips chunks with nothing to say', () => {
		expect(speakable('**')).toBeNull()
		expect(speakable('---')).toBeNull()
		expect(speakable('```')).toBeNull()
	})

	it('keeps the spoken-turn instructions free of markdown', () => {
		expect(VOICE_TURN_INSTRUCTIONS).toContain('voice call')
		expect(speakable(VOICE_TURN_INSTRUCTIONS)).toBe(VOICE_TURN_INSTRUCTIONS)
	})
})
