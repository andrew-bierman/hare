// Pure UX helpers for MCP static HTTP header secret editing.
export const MCP_HEADER_NAME_PRESETS = [
	{ name: 'Authorization', description: 'Bearer or Basic token' },
	{ name: 'X-Api-Key', description: 'Static API key' },
	{ name: 'X-Auth-Token', description: 'Custom auth token' },
] as const

const AUTH_SCHEME_PREFIX = /^[A-Za-z][A-Za-z0-9._-]*\s+\S/

/**
 * Non-blocking hint shown when a user enters an Authorization secret without an auth scheme prefix.
 * Never returns or interpolates any part of the secret value.
 */
export function authorizationSchemeHint(headerName: string, secret: string): string | null {
	if (headerName.trim().toLowerCase() !== 'authorization') return null
	const trimmed = secret.trim()
	if (!trimmed) return null
	if (AUTH_SCHEME_PREFIX.test(trimmed)) return null
	return 'Authorization headers usually include a scheme prefix, such as "Bearer <token>".'
}

/** Deterministic UTC date badge for a secret's `updatedAt` ISO string (hydration-safe). */
export function formatSecretUpdatedDate(updatedAt: string | null | undefined): string | null {
	if (!updatedAt) return null
	const parsed = Date.parse(updatedAt)
	if (!Number.isFinite(parsed)) return null
	return new Date(parsed).toISOString().slice(0, 10)
}
