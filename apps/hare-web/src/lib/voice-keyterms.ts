// Speech-to-text key terms bias recognition toward names and jargon. Limits mirror
// `voice.keyterms` in packages/definition/src/schema.ts.
export const MAX_KEYTERMS = 100
export const MAX_KEYTERM_CHARS = 50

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
