import { randomBytes } from 'node:crypto'
import {
	auth,
	discoverOAuthServerInfo,
	type OAuthClientMetadata,
	type OAuthClientProvider,
	type OAuthDiscoveryState,
	type StoredOAuthClientInformation,
	type StoredOAuthTokens,
} from '@modelcontextprotocol/client'
import { listenForCallback } from './callback'
import type { CredentialStore } from './credentials'
import { CliError, signedOutError } from './errors'
import type { Io } from './io'

const SIGN_IN_TIMEOUT_MS = 5 * 60_000

export const mcpUrl = (origin: string) => new URL('/mcp', origin)

const scopeSet = (scope: string | undefined) => new Set((scope ?? '').split(/\s+/).filter(Boolean))

/** Keeps one server's client registration and tokens in the credential store. */
export class StoredOAuthProvider implements OAuthClientProvider {
	readonly redirectUrl: string
	readonly #store: CredentialStore
	readonly #origin: string
	readonly #signIn?: { state: string; open: (url: URL) => void }
	#verifier?: string
	#discovery?: OAuthDiscoveryState

	constructor(options: {
		store: CredentialStore
		origin: string
		/** Present only during `hare login`; any other command refreshes silently or stops. */
		signIn?: { state: string; redirectUri: string; open: (url: URL) => void }
	}) {
		this.#store = options.store
		this.#origin = options.origin
		this.#signIn = options.signIn
		this.redirectUrl = options.signIn?.redirectUri ?? 'http://127.0.0.1/callback'
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: 'Hare CLI',
			redirect_uris: [this.redirectUrl],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
		}
	}

	state() {
		return this.#signIn?.state ?? ''
	}

	async clientInformation() {
		return (await this.#store.server(this.#origin)).client
	}

	async saveClientInformation(client: StoredOAuthClientInformation) {
		await this.#store.update(this.#origin, { client })
	}

	async tokens() {
		return (await this.#store.server(this.#origin)).tokens
	}

	async saveTokens(tokens: StoredOAuthTokens) {
		await this.#store.update(this.#origin, { tokens })
	}

	redirectToAuthorization(url: URL) {
		if (!this.#signIn) throw signedOutError('Your sign-in has expired or was revoked.')
		// The URL comes from the server's metadata and goes to the system's opener.
		if (url.protocol !== 'https:' && url.protocol !== 'http:') {
			throw new CliError('The server sent a sign-in link that is not a web page.')
		}
		this.#signIn.open(url)
	}

	saveCodeVerifier(verifier: string) {
		this.#verifier = verifier
	}

	codeVerifier() {
		if (!this.#verifier) throw new Error('No sign-in is in progress.')
		return this.#verifier
	}

	saveDiscoveryState(state: OAuthDiscoveryState) {
		this.#discovery = state
	}

	discoveryState() {
		return this.#discovery
	}

	async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery') {
		if (scope === 'all' || scope === 'verifier') this.#verifier = undefined
		if (scope === 'all' || scope === 'discovery') this.#discovery = undefined
		if (scope === 'all' || scope === 'client') {
			await this.#store.update(this.#origin, { client: undefined })
		}
		if (scope === 'all' || scope === 'tokens') {
			await this.#store.update(this.#origin, { tokens: undefined })
		}
	}
}

/** Signs in through the browser: the person picks what to allow on Hare's own consent page. */
export async function signIn(options: {
	io: Io
	store: CredentialStore
	origin: string
	scopes: readonly string[]
	openBrowser: boolean
	port: number
}) {
	const { io, store, origin, scopes, openBrowser, port } = options
	const scope = scopes.join(' ')

	// A client may only ask for scopes it registered, so asking for more takes a new registration.
	const { client } = await store.server(origin)
	const registered = scopeSet((client as { scope?: string } | undefined)?.scope)
	if (client && !scopes.every((name) => registered.has(name))) {
		await store.update(origin, { client: undefined })
	}

	const state = randomBytes(32).toString('base64url')
	const callback = await listenForCallback({ state, port, timeoutMs: SIGN_IN_TIMEOUT_MS })
	try {
		const provider = new StoredOAuthProvider({
			store,
			origin,
			signIn: {
				state,
				redirectUri: callback.redirectUri,
				open: (url) => {
					io.note(`Open this link to sign in:\n\n  ${url}\n`)
					if (openBrowser) io.openBrowser(url.href)
				},
			},
		})
		const serverUrl = mcpUrl(origin)
		await auth(provider, { serverUrl, scope, forceReauthorization: true })
		const { code, iss } = await callback.result
		await auth(provider, { serverUrl, scope, authorizationCode: code, iss })
		await store.update(origin, {}, { makeCurrent: true })
	} finally {
		callback.close()
	}
}

/** Asks the server to end the refresh token (RFC 7009). Returns whether it did. */
export async function revokeRefreshToken(options: {
	origin: string
	clientId: string
	refreshToken: string
}) {
	try {
		const { authorizationServerMetadata } = await discoverOAuthServerInfo(mcpUrl(options.origin))
		// OpenID discovery, where Hare's metadata is found, has no typed field for this endpoint.
		const { revocation_endpoint: endpoint } = (authorizationServerMetadata ?? {}) as {
			revocation_endpoint?: unknown
		}
		if (typeof endpoint !== 'string') return false
		const res = await fetch(endpoint, {
			method: 'POST',
			body: new URLSearchParams({
				client_id: options.clientId,
				token: options.refreshToken,
				token_type_hint: 'refresh_token',
			}),
			signal: AbortSignal.timeout(10_000),
		})
		return res.ok
	} catch {
		return false
	}
}

/** The organization a token is restricted to. Read, not verified: the server checks it on every call. */
export function tokenOrganization(accessToken: string): string | undefined {
	try {
		const payload = JSON.parse(
			Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
		) as { org_id?: unknown }
		return typeof payload.org_id === 'string' ? payload.org_id : undefined
	} catch {
		return undefined
	}
}
