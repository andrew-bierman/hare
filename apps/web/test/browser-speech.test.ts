import { describe, expect, it } from 'vitest'
import {
	extractRecognitionTranscript,
	isSpeechRecognitionSupported,
	isSpeechSynthesisSupported,
	joinTranscript,
} from '../src/lib/browser-speech'

describe('browser speech helpers', () => {
	it('joins transcripts to existing drafts without double spaces', () => {
		expect(joinTranscript('', 'hello world')).toBe('hello world')
		expect(joinTranscript('Draft', '')).toBe('Draft')
		expect(joinTranscript('Draft', 'hello')).toBe('Draft hello')
		expect(joinTranscript('Draft   ', '  hello  ')).toBe('Draft hello')
	})

	it('extracts trimmed transcripts from SpeechRecognition results', () => {
		const results = {
			length: 3,
			0: { length: 1, 0: { transcript: ' hello ' } },
			1: { length: 1, 0: { transcript: '   ' } },
			2: { length: 1, 0: { transcript: 'world' } },
		}
		expect(extractRecognitionTranscript(results)).toBe('hello world')
	})

	it('reports unsupported safely outside a browser window', () => {
		expect(isSpeechRecognitionSupported()).toBe(false)
		expect(isSpeechSynthesisSupported()).toBe(false)
	})
})
