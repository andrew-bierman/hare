// Account-level actions that do not belong to an organization.
const DELETE_ACCOUNT_PATH = '/api/v1/me'

export const DELETE_ACCOUNT_FALLBACK_ERROR = 'Could not delete your account. Please try again.'

export function deleteAccountErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim()) return error.message
	return DELETE_ACCOUNT_FALLBACK_ERROR
}

/** Permanently deletes the signed-in account and its owned organizations via `DELETE /api/v1/me`. */
export async function deleteAccount(fetchImpl: typeof fetch = fetch): Promise<void> {
	const response = await fetchImpl(DELETE_ACCOUNT_PATH, {
		method: 'DELETE',
		headers: { accept: 'application/json' },
	})
	if (response.ok) return

	const body = await response.json().catch(() => null)
	const message =
		body &&
		typeof body === 'object' &&
		'message' in body &&
		typeof body.message === 'string' &&
		body.message.trim()
			? body.message
			: `Could not delete your account (HTTP ${response.status}).`
	throw new Error(message)
}
