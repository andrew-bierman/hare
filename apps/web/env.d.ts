/** Build identifier injected at compile time by Vite (vite.config.ts). */
declare const __HARE_BUILD__: string

// Workers types give `Element.append` the HTMLRewriter signature; the browser's takes nodes too, which the
// Moodbots source (type-checked with ours) relies on.
interface Element {
	append(...nodes: (Node | string)[]): void
}

// hare-web bindings and vars (wrangler.jsonc) and secrets (docs/revamp/auth-setup.md).
declare namespace Cloudflare {
	interface Env {
		DB: D1Database
		/** Static files too large or unsuited for git, served by src/lib/persona-asset.ts. */
		HARE_ASSETS?: R2Bucket
		/** Workers AI binding, used to refresh the model catalog on demand. */
		AI: Ai
		/** hare-agents, which serves /agents/* and Workers RPC (src/server.ts). */
		HARE_AGENTS: Fetcher & {
			runAgent(input: {
				orgId: string
				agentId: string
				userId: string
				prompt: string
				files?: ReadonlyArray<import('@hare/core').RunAgentFile>
				thread?: 'isolated' | 'main'
				idempotencyKey?: string
			}): Promise<
				| {
						ok: true
						result: Omit<import('@hare/core').RunAgentResult, 'output'> & {
							outputJson: string | null
						}
				  }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			getSubrequestBudget(): Promise<import('@hare/definition').TurnSubrequestBudget>
			getMcpConnections(input: {
				orgId: string
				agentId: string
				userId: string
			}): Promise<
				| { ok: true; result: { servers: import('@hare/definition').McpServerConnection[] } }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			uploadAgentFile(input: {
				orgId: string
				agentId: string
				userId: string
				filename: string
				mediaType: string
				bytes: Uint8Array
				origin: string
			}): Promise<
				| { ok: true; result: import('@hare/core').AgentFileMeta }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			downloadAgentFile(input: {
				orgId: string
				agentId: string
				userId: string
				fileId: string
			}): Promise<
				| {
						ok: true
						result: { meta: import('@hare/core').AgentFileMeta; bytes: Uint8Array } | null
				  }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			listAgentFiles(input: {
				orgId: string
				agentId: string
				userId: string
				origin: string
			}): Promise<
				| { ok: true; result: { files: import('@hare/core').AgentFileMeta[] } }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			deleteAgentFile(input: {
				orgId: string
				agentId: string
				userId: string
				fileId: string
			}): Promise<
				| { ok: true; result: { deleted: boolean; id: string } }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			destroyAgentInstances(input: {
				orgId: string
				agentId: string
			}): Promise<
				| { ok: true; result: { destroyed: number } }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
			destroyInstances(input: {
				names: string[]
			}): Promise<
				| { ok: true; result: { destroyed: number } }
				| { ok: false; status: import('@hare/core').OperationErrorStatus; message: string }
			>
		} & import('@hare/definition').WorkflowRpc
		BETTER_AUTH_SECRET?: string
		/** Public origin of hare-web, e.g. https://hare.biermancollective.com. */
		BETTER_AUTH_URL?: string
		/** Public origin of hare-agents, e.g. https://hare-agents.biermancollective.com. */
		HARE_AGENTS_ORIGIN?: string
		GITHUB_CLIENT_ID?: string
		GITHUB_CLIENT_SECRET?: string
		/** Sign in with Apple Services ID; Apple is enabled only when this and a secret (or team/key/private key) are set. */
		APPLE_CLIENT_ID?: string
		/** Static Apple client secret; when absent an ES256 client-secret JWT is generated from the key vars below. */
		APPLE_CLIENT_SECRET?: string
		APPLE_TEAM_ID?: string
		APPLE_KEY_ID?: string
		/** Contents of the Sign in with Apple `.p8` private key. */
		APPLE_PRIVATE_KEY?: string
		/** Native app bundle id used as the audience for Apple id-token sign-in. */
		APPLE_APP_BUNDLE_IDENTIFIER?: string
		/** Comma-separated numeric GitHub user ids allowed to sign in. Empty means nobody. */
		HARE_ALLOWED_GITHUB_IDS?: string
		/** Set to "true" at launch to open GitHub sign-up and show pricing on the landing page. */
		HARE_LAUNCHED?: string
		/** Deployment mode: "hosted" enforces billing & allowlist; "self" (default) relaxes them. */
		HARE_MODE?: string
		/** Comma-separated Better Auth user ids that are platform admins. */
		HARE_ADMIN_USER_IDS?: string
		/** Base64-encoded 32-byte AES-256-GCM key used to envelope-encrypt inbound webhook secrets. */
		WEBHOOK_KEK?: string
		/** Base64-encoded 32-byte AES-256-GCM key for MCP header secrets; falls back to `WEBHOOK_KEK`. */
		MCP_SECRET_KEK?: string
		/** Base64-encoded 32-byte AES-256-GCM key for BYOK provider keys; falls back to `WEBHOOK_KEK`. */
		BYOK_KEK?: string
		/** VAPID public key (base64url) for Web Push; the private key lives on hare-agents only. */
		VAPID_PUBLIC_KEY?: string
		/** Native Workers Rate Limiting bindings (optional so self-host without them fails open). */
		RL_AUTH?: RateLimit
		RL_OAUTH?: RateLimit
		RL_MCP?: RateLimit
		RL_API_WRITE?: RateLimit
		RL_CONNECT_TOKEN?: RateLimit
		/** Kill switch for edge rate limiting; enabled by default unless set to "false". */
		HARE_RL_ENABLED?: string
		/** Optional global Retry-After override (seconds) for 429 responses. */
		HARE_RL_RETRY_AFTER?: string
		HARE_RL_AUTH_RETRY_AFTER?: string
		HARE_RL_OAUTH_RETRY_AFTER?: string
		HARE_RL_MCP_RETRY_AFTER?: string
		HARE_RL_API_WRITE_RETRY_AFTER?: string
		HARE_RL_CONNECT_TOKEN_RETRY_AFTER?: string
		/** Per-recipient limit on outbound mail (sign-in links, invites). */
		RL_EMAIL_SEND?: RateLimit
		HARE_RL_EMAIL_SEND_RETRY_AFTER?: string
		/** Cloudflare Email Sending. Without it (and HARE_EMAIL_FROM) no mail is sent. */
		EMAIL?: {
			send(message: {
				from: string | { email: string; name: string }
				to: string
				subject: string
				text: string
				html: string
			}): Promise<unknown>
		}
		/** The address mail is sent from; its domain must be onboarded to Email Sending. */
		HARE_EMAIL_FROM?: string
		/** Sign-in by emailed link is on wherever mail is set up; "false" disables it for the deployment. */
		HARE_EMAIL_SIGN_IN?: string
		/** How long a sign-in link works, in seconds (default 600). */
		HARE_EMAIL_LINK_TTL_SECONDS?: string
		/** Platform switches and the test mailboxes (src/lib/email-sign-in.ts, src/lib/test-inbox.ts). */
		PLATFORM_KV?: KVNamespace
		/** Comma-separated addresses whose latest inbound message is kept for automated sign-in tests. */
		HARE_TEST_INBOX_ADDRESSES?: string
	}
}

declare module '*/public/push-sw.js' {}
declare module '*/public/sw.js' {}
