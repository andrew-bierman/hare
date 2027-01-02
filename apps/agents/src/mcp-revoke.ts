// Revoking what a chat instance was granted by its OAuth MCP servers (RFC 7009), before it is destroyed and the
// tokens with it. Best effort: a server with no revocation endpoint, and a static header secret, cannot be
// revoked from here, and nothing tries again once the instance is gone.

/** For one instance, all its servers together: destroying it must not wait on a server that hangs. */
const REVOKE_TIMEOUT_MS = 10_000

/** What the Agents SDK stores: the tokens, stamped with the authorization server that issued them. */
type StoredTokens = { access_token: string; refresh_token?: string; issuer?: string }
type StoredClient = { client_id: string; client_secret?: string }

/**
 * The issuer's own revocation endpoint, from its RFC 8414 or OpenID discovery document. Read here because the
 * MCP SDK drops `revocation_endpoint` from OpenID documents.
 */
async function revocationEndpoint(issuer: string, signal: AbortSignal) {
	const { origin, pathname } = new URL(issuer)
	const path = pathname.replace(/\/$/, '')
	for (const url of [
		`${origin}/.well-known/oauth-authorization-server${path}`,
		`${origin}/.well-known/openid-configuration${path}`,
		`${origin}${path}/.well-known/openid-configuration`,
	]) {
		const response = await fetch(url, { signal, redirect: 'manual' })
		if (!response.ok) continue
		const metadata = (await response.json()) as { issuer?: string; revocation_endpoint?: string }
		// A document for another issuer says nothing about this one.
		if (metadata.issuer === issuer) return metadata.revocation_endpoint
	}
	return undefined
}

export async function revokeMcpGrants(
	/** The instance's storage, where the Agents SDK keeps `/{instance}/{server}/{client}/token`. */
	storage: DurableObjectStorage,
	instanceName: string,
	servers: ReadonlyArray<{ id: string }>,
) {
	const signal = AbortSignal.timeout(REVOKE_TIMEOUT_MS)
	await Promise.all(
		servers.map(async (server) => {
			try {
				const stored = await storage.list<StoredTokens>({
					prefix: `/${instanceName}/${server.id}/`,
				})
				for (const [key, tokens] of stored) {
					if (!key.endsWith('/token')) continue
					const client = await storage.get<StoredClient>(key.replace(/token$/, 'client_info/'))
					// A token goes only to the authorization server that issued it.
					const endpoint = tokens.issuer && (await revocationEndpoint(tokens.issuer, signal))
					if (!client || !endpoint || new URL(endpoint).protocol !== 'https:') {
						console.warn('A connected account cannot be revoked')
						continue
					}
					const body = new URLSearchParams({
						token: tokens.refresh_token ?? tokens.access_token,
						token_type_hint: tokens.refresh_token ? 'refresh_token' : 'access_token',
						client_id: client.client_id,
					})
					if (client.client_secret) body.set('client_secret', client.client_secret)
					const response = await fetch(endpoint, {
						method: 'POST',
						body,
						signal,
						redirect: 'manual',
					})
					if (!response.ok)
						console.error('A connected account was not revoked, status', response.status)
				}
			} catch (error) {
				// The kind of error only: its message may quote what was sent.
				console.error(
					'Could not revoke a connected account',
					error instanceof Error ? error.name : typeof error,
				)
			}
		}),
	)
}
