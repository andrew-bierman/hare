// Speech-to-text key terms bias recognition toward names and jargon. Limits mirror
// `voice.keyterms` in packages/definition/src/schema.ts.
export const MAX_KEYTERMS = 100
export const MAX_KEYTERM_CHARS = 50

/** Splits a comma- or newline-separated list into trimmed, non-empty key terms. */
export function parseKeyterms(text: string): string[] {
	return text
		.split(/[,\n]+/)
		.map((term) => term.trim())
		.filter((term) => term.length > 0)
}

/** Renders key terms into an editable comma-separated list. */
export function formatKeyterms(terms: readonly string[] | undefined): string {
	return terms?.join(', ') ?? ''
}

/** Why the list cannot be saved because of its length, or null when it can. */
export function keytermsLimitProblem(count: number): string | null {
	return count > MAX_KEYTERMS ? `Use ${MAX_KEYTERMS} key terms or fewer.` : null
}

/** Why a key term cannot be saved, or null when it can. */
export function keytermProblem(term: string): string | null {
	if (term.trim().length === 0) return 'Key term cannot be empty.'
	if (term.length > MAX_KEYTERM_CHARS) {
		return `Key term must be ${MAX_KEYTERM_CHARS} characters or fewer.`
	}
	return null
}

/** What speech recognition receives for the current `voice.keyterms` values. */
export function keytermsEffectiveLabel(terms: readonly string[]): string {
	if (terms.length === 0) return 'Effective: no key terms — default speech recognition.'
	return `Effective: ${terms.length} key term${terms.length === 1 ? '' : 's'} sent to speech recognition.`
}
