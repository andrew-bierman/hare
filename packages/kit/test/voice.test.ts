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

	it('separates text on either side of a tool call, so the first part is a whole sentence', async () => {
		const text = streamTurnText(async (callback) => {
			await callback.onEvent(chunk({ type: 'text-start', id: 'a' }))
			await callback.onEvent(chunk({ type: 'text-delta', id: 'a', delta: 'Let me check.' }))
			await callback.onEvent(chunk({ type: 'text-end', id: 'a' }))
			await callback.onEvent(chunk({ type: 'tool-input-start', toolCallId: 'c' }))
			await callback.onEvent(chunk({ type: 'text-start', id: 'b' }))
			await callback.onEvent(chunk({ type: 'text-delta', id: 'b', delta: 'You have two.' }))
			await callback.onEvent(chunk({ type: 'text-end', id: 'b' }))
			await callback.onDone()
		})
		expect(await collect(text)).toEqual(['Let me check.', ' ', 'You have two.'])
	})

	it('throws when the turn rejects', async () => {
		const text = streamTurnText(async () => {
			throw new Error('no such agent')
		})
		await expect(collect(text)).rejects.toThrow('no such agent')
	})

	it('ignores text and errors that arrive after the turn is done', async () => {
		const text = streamTurnText(async (callback) => {
			await callback.onDone()
			await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: 'late' }))
			await callback.onError('late')
		})
		expect(await collect(text)).toEqual([])
	})

	it('preserves high-volume delta ordering, skips non-text events, and handles unicode-escaped types', async () => {
		const expected: string[] = []
		const text = streamTurnText(async (callback) => {
			for (let i = 0; i < 150; i++) {
				await callback.onEvent(chunk({ type: 'reasoning-delta', delta: `think-${i}` }))
				const piece = `t${i} `
				expected.push(piece)
				await callback.onEvent(chunk({ type: 'text-delta', id: 't', delta: piece }))
			}
			// Unicode-escaped `"text-delta"` must still be parsed.
			expected.push('escaped')
			await callback.onEvent('{"type":"\\u0074ext-delta","delta":"escaped"}')
			await callback.onDone()
		})
		expect(await collect(text)).toEqual(expected)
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

	it('keeps the punctuation around a bare URL', () => {
		expect(speakable('Go to https://example.com/a, then stop.')).toBe('Go to link, then stop.')
		expect(speakable('It is live (see https://example.com/a?b=1).')).toBe('It is live (see link).')
	})

	it('keeps paragraphs apart', () => {
		expect(speakable('Two things\n\nFirst, rest')).toBe('Two things\nFirst, rest')
	})

	it('reads table rows as lines, without the separator row', () => {
		expect(speakable('| Name | Age |\n|:---|---:|\n| Bob | 3 |')).toBe('Name, Age\nBob, 3')
		expect(speakable('|---|---|')).toBeNull()
	})

	it('keeps text that merely starts with dashes', () => {
		expect(speakable('--- and then it stopped')).toBe('--- and then it stopped')
	})

	it('drops markers whose other half is in another sentence', () => {
		expect(speakable('**The build is done.')).toBe('The build is done.')
		expect(speakable('Nothing else failed.**')).toBe('Nothing else failed.')
		expect(speakable('```ts\nconst a = 1.')).toBe('const a = 1.')
		expect(speakable('That is 2**3')).toBe('That is 2**3')
		expect(speakable('It is (a+b)**2')).toBe('It is (a+b)**2')
		expect(speakable('It is 2**(n+1)')).toBe('It is 2**(n+1)')
	})

	it('speaks digits and other scripts', () => {
		expect(speakable('42')).toBe('42')
		expect(speakable('こんにちは。元気ですか？')).toBe('こんにちは。元気ですか？')
		expect(speakable('हिन्दी में')).toBe('हिन्दी में')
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

	it('handles plain-text fast path, keycap emoji, setext headers, and ordered lists identically', () => {
		expect(speakable('I checked your calendar and you have two meetings today.')).toBe(
			'I checked your calendar and you have two meetings today.',
		)
		expect(speakable('  Multiple   spaces\tand\n\nparagraphs  ')).toBe(
			'Multiple spaces and\nparagraphs',
		)
		expect(speakable('Step 1️⃣ done')).toBe('Step done')
		expect(speakable('Title\n=====\nBody')).toBe('Title\nBody')
		expect(speakable('1. First item\n2. Second item')).toBe('First item\nSecond item')
	})

	it('strips table pipes and line-edge commas/spaces in linear time without backtracking', () => {
		expect(speakable(' , a , \n\t, b | | c , \n , d')).toBe('a\nb, , c\nd')
		const manyTabs = '\t'.repeat(20_000)
		expect(speakable(`| ${manyTabs}hello`)).toBe('hello')
		expect(speakable(`a${manyTabs} | b`)).toBe('a, b')
		expect(speakable(`a${manyTabs}b`)).toBe('a b')
		expect(speakable(`${manyTabs}hello${manyTabs}`)).toBe('hello')
	})
})
