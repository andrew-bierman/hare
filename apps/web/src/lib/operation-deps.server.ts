import { env, waitUntil } from 'cloudflare:workers'
import {
	type OperationDeps,
	OperationError,
	type OperationErrorStatus,
	getHareOpenApiSpec,
} from '@hare/core'
import { createDb } from '@hare/data'
import { isSelfHosted, parseHareMode } from '@hare/kit'
import { APIError } from 'better-auth/api'
import { type AppleConfigEnv, isAppleConfigured } from './apple-config'
import { type AppleTokenEnv, endUnlinkedAppleAccess, revokeAppleTokens } from './apple-tokens'
import { revokeGithubGrant } from './github-grant'
import { isLaunched } from './auth'
import { getAuth } from './auth-guards'
import { emailSignInStatus, writeEmailSignInSwitch } from './email-sign-in'
import { isMailConfigured, linkMail, MailError, sendMail } from './mailer'
import { signConnectToken } from './connect-token'
import { agentFilesViaBinding } from './files.server'
import { readMcpConnectionsViaBinding } from './mcp-connections.server'
import { runAgentViaBinding } from './run-agent.server'
import { destroyAgentInstancesViaBinding, destroyInstancesViaBinding } from './delete-agent.server'
import { workflowsViaBinding } from './workflows.server'

const STATUS_MAP: Partial<Record<number, OperationErrorStatus>> = {
	400: 'BAD_REQUEST',
	401: 'UNAUTHORIZED',
	402: 'PAYMENT_REQUIRED',
	403: 'FORBIDDEN',
	404: 'NOT_FOUND',
	409: 'CONFLICT',
	429: 'TOO_MANY_REQUESTS',
}

/**
 * Single source of truth for the operation dependencies shared by every
 * transport (REST via `getApi`, MCP via `handleMcpRequest`). Both entry
 * points spread this result, so a field added here reaches every caller
 * and can never drift between transports again.
 *
 * `hareHosts` includes the request host when a request is supplied, so
 * per-request host checks stay identical on both paths.
 */
export function buildOperationDeps(options: { request?: Request } = {}): OperationDeps {
	const db = createDb(env.DB)
	const mode = parseHareMode(env.HARE_MODE)
	const hareHosts = [env.BETTER_AUTH_URL, env.HARE_AGENTS_ORIGIN].filter((v): v is string =>
		Boolean(v?.trim()),
	)
	if (options.request) {
		const requestHost =
			(options.request.headers.get('host') ?? '').split(':')[0] ||
			new URL(options.request.url).hostname
		if (requestHost && !hareHosts.includes(requestHost)) hareHosts.push(requestHost)
	}
	return {
		db,
		ai: env.AI,
		background: waitUntil,
		fetch: (url, init) => fetch(url, init),
		hareHosts,
		mode,
		launched: isLaunched(env),
		webhookKek: env.WEBHOOK_KEK,
		mcpSecretKek: env.MCP_SECRET_KEK,
		byokKek: env.BYOK_KEK,
		webhookBaseUrl: env.BETTER_AUTH_URL,
		signInConfig: {
			mode,
			githubConfigured: Boolean(env.GITHUB_CLIENT_ID?.trim() && env.GITHUB_CLIENT_SECRET?.trim()),
			appleConfigured: isAppleConfigured(env as unknown as AppleConfigEnv),
			emailPasswordEnabled: isSelfHosted(env.HARE_MODE),
		},
		vapidPublicKey: env.VAPID_PUBLIC_KEY?.trim() || undefined,
		emailSignIn: {
			status: () => emailSignInStatus(env),
			setSwitch: (on) => writeEmailSignInSwitch({ env, on }),
		},
		sendLinkMail: isMailConfigured(env)
			? async (mail) => {
					try {
						await sendMail({ env, mail: linkMail(mail) })
					} catch (error) {
						if (error instanceof MailError && error.reason === 'rate_limited')
							throw new OperationError('TOO_MANY_REQUESTS', error.message)
						throw error
					}
				}
			: undefined,
		getOpenApiSpec: getHareOpenApiSpec,
		runAgent: runAgentViaBinding,
		destroyAgentInstances: destroyAgentInstancesViaBinding,
		destroyInstances: destroyInstancesViaBinding,
		revokeAppleTokens: (tokens) => revokeAppleTokens(env as unknown as AppleTokenEnv, tokens),
		revokeGithubGrant: (accessToken) =>
			revokeGithubGrant(env as unknown as Parameters<typeof revokeGithubGrant>[0], accessToken),
		endUnlinkedAppleAccess: (unlinked) =>
			endUnlinkedAppleAccess({ db, env: env as unknown as AppleTokenEnv, unlinked }),
		files: agentFilesViaBinding,
		readMcpConnections: readMcpConnectionsViaBinding,
		workflows: workflowsViaBinding,
		// Display only, so a `hare-agents` that cannot answer (mid-deploy) leaves the line out.
		readSubrequestBudget: async () => {
			try {
				return await env.HARE_AGENTS.getSubrequestBudget()
			} catch (error) {
				console.warn('Could not read the subrequest budget', error)
				return null
			}
		},
		signConnectToken: async (signOptions) => {
			try {
				return await signConnectToken({ auth: getAuth(), db, ...signOptions })
			} catch (error) {
				if (error instanceof APIError) {
					// A fault on our side (a 5xx) is not the caller's to fix: let it surface as a server error.
					const status = STATUS_MAP[error.statusCode]
					if (!status) throw error
					throw new OperationError(status, error.body?.message ?? status)
				}
				throw error
			}
		},
	}
}
