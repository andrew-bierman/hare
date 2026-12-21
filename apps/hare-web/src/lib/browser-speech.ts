// Browser SpeechRecognition (dictation) and speechSynthesis (read aloud) helpers.
// Uses only free built-in browser APIs with SSR-safe feature detection.

export interface SpeechRecognitionAlternativeLike {
	transcript: string
}

export interface SpeechRecognitionResultLike {
	readonly length: number
	readonly isFinal?: boolean
	[index: number]: SpeechRecognitionAlternativeLike | undefined
}

export interface SpeechRecognitionResultListLike {
	readonly length: number
	[index: number]: SpeechRecognitionResultLike | undefined
}

export interface SpeechRecognitionEventLike {
	readonly results: SpeechRecognitionResultListLike
}

export interface SpeechRecognitionErrorEventLike {
	readonly error: string
}

export interface SpeechRecognitionLike {
	continuous: boolean
	interimResults: boolean
	lang: string
	onresult: ((event: SpeechRecognitionEventLike) => void) | null
	onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null
	onend: (() => void) | null
	start(): void
	stop(): void
	abort(): void
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike

export function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
	if (typeof window === 'undefined') return null
	const win = window as unknown as {
		SpeechRecognition?: SpeechRecognitionCtor
		webkitSpeechRecognition?: SpeechRecognitionCtor
	}
	return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null
}

export function isSpeechRecognitionSupported(): boolean {
	return getSpeechRecognitionCtor() !== null
}

export function isSpeechSynthesisSupported(): boolean {
	return typeof window !== 'undefined' && 'speechSynthesis' in window
}

/** Concatenates transcripts returned by a SpeechRecognition result list. */
export function extractRecognitionTranscript(results: SpeechRecognitionResultListLike): string {
	const parts: string[] = []
	for (let i = 0; i < results.length; i++) {
		const text = results[i]?.[0]?.transcript?.trim()
		if (text) parts.push(text)
	}
	return parts.join(' ')
}

/** Appends a recognized transcript to an existing draft without double spaces. */
export function joinTranscript(prefix: string, transcript: string): string {
	const cleanPrefix = prefix.trimEnd()
	const cleanTranscript = transcript.trim()
	if (!cleanPrefix) return cleanTranscript
	if (!cleanTranscript) return cleanPrefix
	return `${cleanPrefix} ${cleanTranscript}`
}
