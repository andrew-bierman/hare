// Pure presentation/feedback helpers and copy for BYOK provider keys UI.
import type { ByokKeyTestResult, OrgProviderKeyMetadata } from '@/lib/byok'
import type { ByokKeyFormState } from '@/lib/byok-key-form'

export const BYOK_KEYS_TITLE = 'Provider keys (BYOK)'
export const BYOK_KEYS_HINT =
	'Add as many provider keys and gateways of your own as you need. A gateway (Cloudflare AI Gateway or your own URL) decides where requests go; a custom model is any model ID you then type in an agent’s settings. Hare does not bill model usage that runs on them: your provider does. Keys are encrypted and never shown again. If a saved key stops working, requests fail instead of using your credits.'

export interface ByokFeedback {
	kind: 'success' | 'error'
	message: string
}

/** The row action in flight, so its row can show it and conflicting actions can lock. */
export interface ByokPendingAction {
	action: 'test' | 'delete'
	provider: string
}

/** What a key test found, in the admin's words. The provider's detail never holds the key. */
export function byokTestFeedback(provider: string, result: ByokKeyTestResult): ByokFeedback {
	if (result.ok) return { kind: 'success', message: `Key for ${provider} works.` }
	const detail = result.detail ? ` ${result.detail}` : ''
	switch (result.reason) {
		case 'unreachable':
			return {
				kind: 'error',
				message: `Could not check the ${provider} key: its endpoint is unreachable.${detail}`,
			}
		case 'invalid':
			return { kind: 'error', message: `The ${provider} key was refused.${detail}` }
		default:
			return { kind: 'error', message: `Key for ${provider} is ${result.reason ?? 'invalid'}.` }
	}
}

/** What a test of an unsaved form found. A gateway checks its own token, never the provider key beside it. */
export function byokCheckFeedback(form: ByokKeyFormState, result: ByokKeyTestResult): ByokFeedback {
	const provider = form.provider.trim()
	if (!result.ok) return byokTestFeedback(provider, result)
	const untested =
		form.kind === 'cloudflare' && form.apiKey.trim()
			? ' The provider key is checked when an agent first uses it.'
			: ''
	return { kind: 'success', message: `${provider} is connected but not saved yet.${untested}` }
}

export function redactByokKey(message: string, secrets: readonly string[]): string {
	return secrets.filter(Boolean).reduce((text, s) => text.split(s).join('[redacted]'), message)
}

export function byokKeyStatusLabel(status: OrgProviderKeyMetadata['status']): string {
	return status === 'active' ? 'Active' : 'Revoked'
}

/** With no stored key, models with a catalog price run on credits and custom models without one are refused. */
export function byokDeleteDescription(provider: string): string {
	return `Agents stop using this key. ${provider} models with a Hare price are billed to your credits instead. Agents using a custom model that relies on this key stop working until you change their model or add a new key. The stored key cannot be recovered.`
}

export function isByokLedgerEntry(entry: {
	credential?: string | null
	meter?: string | null
}): boolean {
	return entry.credential === 'byok' || entry.meter === 'byok_fee'
}

export function byokCredentialCount(entries: readonly { credential?: string | null }[]): number {
	return entries.filter((e) => e.credential === 'byok').length
}
