/** Last-account refusal message, shared by the disabled state and the click guard. */
export const LAST_SIGN_IN_METHOD_MESSAGE =
	'You cannot remove your last sign-in method. Link another sign-in method first.'

export async function fetchLinkedAccounts<TAccount>(options: {
	listAccounts: () => Promise<{ data?: TAccount[] | null; error?: { message?: string } | null }>
	isCurrent: () => boolean
}): Promise<{ ok: true; accounts: TAccount[] } | { ok: false; message: string } | null> {
	try {
		const result = await options.listAccounts()
		if (!options.isCurrent()) return null
		if (result.error) {
			return { ok: false, message: result.error.message || 'Could not load linked accounts.' }
		}
		return { ok: true, accounts: Array.isArray(result.data) ? result.data : [] }
	} catch (error) {
		if (!options.isCurrent()) return null
		return {
			ok: false,
			message: error instanceof Error ? error.message : 'Could not load linked accounts.',
		}
	}
}
