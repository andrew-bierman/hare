import {
	Client,
	InsufficientScopeError,
	SdkError,
	SdkErrorCode,
	SdkHttpError,
	StreamableHTTPClientTransport,
	type Tool,
	UnauthorizedError,
} from '@modelcontextprotocol/client'
import packageJson from '../package.json' with { type: 'json' }
import type { CredentialStore } from './credentials'
import { CliError, signedOutError } from './errors'
import { mcpUrl, StoredOAuthProvider, tokenOrganization } from './oauth'

export type Operation = Tool

/** What a command needs from Hare. The MCP server lists every operation, so the CLI holds no copy of the API. */
export interface HareApi {
	origin: string
	/** The organization this sign-in is restricted to. */
	organizationId: () => Promise<string>
	operations: () => Promise<Operation[]>
	call: <T = unknown>(
		name: string,
		args?: Record<string, unknown>,
		options?: { timeoutMs?: number },
	) => Promise<T>
	close: () => Promise<void>
}

/** Raised when a call may have reached the server although no answer came back. */
export class TimedOutError extends CliError {}

const SCOPE_HINTS: Record<string, string> = {
	'hare:write': 'This sign-in is read-only. Run `hare login` to allow changes.',
	'hare:admin': 'Platform admins can run `hare login --admin`.',
}

function explain(error: unknown, origin: string): unknown {
	if (error instanceof CliError) return error
	if (error instanceof InsufficientScopeError) {
		const scope = error.requiredScope ?? ''
		return new CliError(`This operation needs the ${scope || 'right'} scope.`, {
			hint: SCOPE_HINTS[scope],
		})
	}
	if (error instanceof UnauthorizedError) {
		return signedOutError('Your sign-in has expired or was revoked.')
	}
	if (error instanceof SdkHttpError) {
		if (error.status === 401) return signedOutError('Your sign-in has expired or was revoked.')
		if (error.status === 429) {
			return new CliError('Too many requests.', { hint: 'Wait a minute and try again.' })
		}
		return new CliError(`${origin} answered HTTP ${error.status}.`)
	}
	if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) {
		return new TimedOutError('Hare did not answer in time.')
	}
	// fetch reports every network failure as a TypeError and keeps the reason in `cause`.
	if (error instanceof TypeError) {
		const { cause } = error
		return new CliError(
			`Could not reach ${origin}${cause instanceof Error ? `: ${cause.message}` : '.'}`,
		)
	}
	return error
}

/** Connects with the stored sign-in, which is refreshed as needed. */
export async function connect(options: {
	store: CredentialStore
	origin: string
}): Promise<HareApi> {
	const { store, origin } = options
	if (!(await store.server(origin)).tokens) {
		throw signedOutError(`You are not signed in to ${origin}.`)
	}
	const client = new Client({ name: 'hare-cli', version: packageJson.version })
	const transport = new StreamableHTTPClientTransport(mcpUrl(origin), {
		authProvider: new StoredOAuthProvider({ store, origin }),
		onInsufficientScope: 'throw',
	})
	try {
		await client.connect(transport)
	} catch (error) {
		throw explain(error, origin)
	}

	let listed: Promise<Operation[]> | undefined
	const api: HareApi = {
		origin,
		operations: () => {
			listed ??= client.listTools().then(
				({ tools }) => tools,
				(error: unknown) => {
					throw explain(error, origin)
				},
			)
			return listed
		},
		organizationId: async () => {
			const { tokens } = await store.server(origin)
			const fromToken = tokens && tokenOrganization(tokens.access_token)
			if (fromToken) return fromToken
			const me = await api.call<{ activeOrganizationId: string | null }>('getMe')
			if (!me.activeOrganizationId) throw new CliError('You do not belong to an organization.')
			return me.activeOrganizationId
		},
		call: async <T>(
			name: string,
			args: Record<string, unknown> = {},
			{ timeoutMs = 60_000 }: { timeoutMs?: number } = {},
		) => {
			const result = await client
				.callTool({ name, arguments: args }, { timeout: timeoutMs })
				.catch((error: unknown) => {
					throw explain(error, origin)
				})
			const text = result.content
				.flatMap((part) => (part.type === 'text' ? [part.text] : []))
				.join('\n')
			if (result.isError) throw operationError(text)
			// The text holds the result itself; `structuredContent` wraps a list in an object.
			return JSON.parse(text) as T
		},
		close: () => client.close(),
	}
	return api
}

/** `/mcp` reports a refused operation as `STATUS: message`. */
export function operationError(text: string) {
	const [, status, message] = /^([A-Z_]+): ([\s\S]+)$/.exec(text) ?? []
	if (status === 'UNAUTHORIZED') return signedOutError(message)
	return new CliError(message ?? (text || 'The operation failed.'))
}
