/**
 * Ends Hare's grant for the person whose access token this is, which revokes every token of theirs for it
 * and takes Hare off their authorized apps. Throws when GitHub did not do it.
 */
export async function revokeGithubGrant(
	env: { GITHUB_CLIENT_ID?: string; GITHUB_CLIENT_SECRET?: string },
	accessToken: string,
): Promise<void> {
	const { GITHUB_CLIENT_ID: id, GITHUB_CLIENT_SECRET: secret } = env
	if (!id || !secret) return
	const response = await fetch(`https://api.github.com/applications/${id}/grant`, {
		method: 'DELETE',
		headers: {
			accept: 'application/vnd.github+json',
			authorization: `Basic ${btoa(`${id}:${secret}`)}`,
			'user-agent': 'hare',
		},
		body: JSON.stringify({ access_token: accessToken }),
		signal: AbortSignal.timeout(10_000),
	})
	// 404 and 422: there is no such grant or token any more.
	if (!response.ok && response.status !== 404 && response.status !== 422)
		throw Object.assign(new Error(`GitHub answered ${response.status}`), {
			status: response.status,
		})
}
