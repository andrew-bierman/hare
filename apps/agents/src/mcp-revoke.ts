// Revoking what a chat instance was granted by its OAuth MCP servers (RFC 7009), before it is destroyed and the
// tokens with it. Best effort: a server with no revocation endpoint, and a static header secret, cannot be
// revoked from here, and nothing tries again once the instance is gone.
import {
	discoverOAuthServerInfo,
	type OAuthClientInformationMixed,
	type StoredOAuthTokens,
} from '@modelcontextprotocol/client'

/** For one instance, all its servers together: destroying it must not wait on a server that hangs. */
const REVOKE_TIMEOUT_MS = 10_000

export async function revokeMcpGrants(
	/** The instance's storage, where the Agents SDK keeps `/{instance}/{server}/{client}/token`. */
	storage: DurableObjectStorage,
	instanceName: string,
	servers: ReadonlyArray<{ id: string; server_url: string }>,
) {
	const signal = AbortSignal.timeout(REVOKE_TIMEOUT_MS)
	const fetchFn = (url: string | URL, init?: RequestInit) => fetch(url, { ...init, signal })
	await Promise.all(
		servers.map(async (server) => {
			try {
				const stored = await storage.list<StoredOAuthTokens>({
					prefix: `/${instanceName}/${server.id}/`,
				})
				for (const [key, tokens] of stored) {
					if (!key.endsWith('/token')) continue
					const client = await storage.get<OAuthClientInformationMixed>(
						key.replace(/token$/, 'client_info/'),
					)
					const { authorizationServerMetadata: metadata } = await discoverOAuthServerInfo(
						server.server_url,
						{ fetchFn },
					)
					// OpenID metadata does not declare it in the SDK type, though servers send it.
					const endpoint = (metadata as { revocation_endpoint?: string } | undefined)
						?.revocation_endpoint
					// A token goes only to the authorization server that issued it.
					if (!client || !endpoint || (tokens.issuer && tokens.issuer !== metadata?.issuer))
						continue
					if (new URL(endpoint).protocol !== 'https:') continue
					const body = new URLSearchParams({
						token: tokens.refresh_token ?? tokens.access_token,
						token_type_hint: tokens.refresh_token ? 'refresh_token' : 'access_token',
						client_id: client.client_id,
					})
					if (client.client_secret) body.set('client_secret', client.client_secret)
					const response = await fetchFn(endpoint, { method: 'POST', body, redirect: 'manual' })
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
