// Account-level actions that do not belong to an organization.
const DELETE_ACCOUNT_PATH = '/api/v1/me'

export const DELETE_ACCOUNT_FALLBACK_ERROR = 'Could not delete your account. Please try again.'

export function deleteAccountErrorMessage(error: unknown): string {
	if (error instanceof Error && error.message.trim()) return error.message
	return DELETE_ACCOUNT_FALLBACK_ERROR
}

/** The same words as the Apple app's: nothing says whether the account was deleted. */
export const DELETION_UNCONFIRMED =
	"We couldn't confirm that your account was deleted. Sign in to check. If it's gone, signing in creates a new account."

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
	}).catch(() => {
		throw new Error(DELETION_UNCONFIRMED)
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
			: response.status >= 500
				? DELETION_UNCONFIRMED
				: `Could not delete your account (HTTP ${response.status}).`
	throw new Error(message)
}
