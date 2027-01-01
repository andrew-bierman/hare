// Account-level actions that do not belong to an organization.
const DELETE_ACCOUNT_PATH = '/api/v1/me'

export const DELETE_ACCOUNT_FALLBACK_ERROR = 'Could not delete your account. Please try again.'

export function deleteAccountErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim()) return error.message
	return DELETE_ACCOUNT_FALLBACK_ERROR
}

export const APPLE_ACCESS_REMAINS =
	'Your account is deleted, but Apple still lists Hare. To remove it, open Settings on your iPhone, tap your name, then Sign in with Apple, select Hare and tap Delete.'

/**
 * Permanently deletes the signed-in account and its owned organizations via `DELETE /api/v1/me`.
 * `appleAccessRemains`: they used Sign in with Apple, and have to remove Hare there themselves.
 */
export async function deleteAccount(
	fetchImpl: typeof fetch = fetch,
): Promise<{ appleAccessRemains: boolean }> {
	const response = await fetchImpl(DELETE_ACCOUNT_PATH, {
		method: 'DELETE',
		headers: { accept: 'application/json' },
	})
	const body = await response
		.json<{ appleAccessRemains?: unknown; message?: unknown } | null>()
		.catch(() => null)
	if (response.ok) return { appleAccessRemains: body?.appleAccessRemains === true }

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
