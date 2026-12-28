// Client helpers for per-server MCP static HTTP header secrets via Eden `/api/v1`.
// Secrets are write-only: status responses only report configured state and header name.
// Never persist, log, cache, or return a plaintext secret from this module.
import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export type McpServerSecretStatus = {
	configured: boolean
	headerName: string | null
	updatedAt: string | null
}

export type McpServerSecretInput = {
	headerName: string
	secret: string
}

/** Prefix key for all MCP server secrets of an agent (for list invalidation). */
export const mcpServerSecretsQueryKey = (orgId: string, agentId: string) =>
	['agents', orgId, agentId, 'mcp-servers'] as const

/** Exact key for one MCP server's header-secret status. Never includes a secret value. */
export const mcpServerSecretQueryKey = (orgId: string, agentId: string, serverName: string) =>
	[...mcpServerSecretsQueryKey(orgId, agentId), serverName, 'secret'] as const

// Eden treaty proxies are thenable-looking (`.then` resolves as a path segment), so never await one
// directly; resolve it inside a plain object instead.
const secretTarget = async (orgId: string, agentId: string, serverName: string) => {
	const { v1 } = await apiClient()
	return { secret: v1.orgs({ orgId }).agents({ agentId })['mcp-servers']({ serverName }).secret }
}

export const mcpServerSecretQuery = (orgId: string, agentId: string, serverName: string) =>
	queryOptions({
		queryKey: mcpServerSecretQueryKey(orgId, agentId, serverName),
		queryFn: () => getSecretStatus(orgId, agentId, serverName),
		enabled: Boolean(orgId && agentId && serverName),
	})

export async function getSecretStatus(
	orgId: string,
	agentId: string,
	serverName: string,
): Promise<McpServerSecretStatus> {
	const { secret } = await secretTarget(orgId, agentId, serverName)
	return unwrap(await secret.get())
}

export async function putSecret(
	orgId: string,
	agentId: string,
	serverName: string,
	input: McpServerSecretInput,
): Promise<McpServerSecretStatus> {
	const { secret } = await secretTarget(orgId, agentId, serverName)
	return unwrap(
		await secret.put({
			headerName: input.headerName,
			secret: input.secret,
		}),
	)
}

export async function deleteSecret(
	orgId: string,
	agentId: string,
	serverName: string,
): Promise<McpServerSecretStatus> {
	const { secret } = await secretTarget(orgId, agentId, serverName)
	return unwrap(await secret.delete())
}

// Short aliases for callers that name the helpers after the resource ("McpHeaderSecret...").
export type McpHeaderSecretStatus = McpServerSecretStatus
export type McpHeaderSecretInput = McpServerSecretInput
export const mcpHeaderSecretsQueryKey = mcpServerSecretsQueryKey
export const mcpHeaderSecretQueryKey = mcpServerSecretQueryKey
export const mcpHeaderSecretQuery = mcpServerSecretQuery
export const getMcpHeaderSecretStatus = getSecretStatus
export const putMcpHeaderSecret = putSecret
export const deleteMcpHeaderSecret = deleteSecret

export const MCP_HEADER_SECRET_TITLE = 'Static HTTP header secret'
export const MCP_HEADER_SECRET_HINT =
	'Sent with every request to this MCP server. The stored secret is never shown again; the header name is public metadata.'
export const MCP_HEADER_NAME_MAX = 256
const MCP_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export interface McpHeaderSecretFormState {
	headerName: string
	secret: string
}

export interface McpHeaderSecretProblems {
	headerName: string | null
	secret: string | null
}

export interface McpHeaderSecretFeedback {
	kind: 'success' | 'error'
	message: string
}

/** Validates the pair the PUT endpoint accepts: HTTP token header name plus one-line non-empty value. */
export function headerSecretProblems(input: McpHeaderSecretFormState): McpHeaderSecretProblems {
	const headerName = input.headerName.trim()
	let headerNameProblem: string | null = null
	if (!headerName) {
		headerNameProblem = 'Enter a header name.'
	} else if (headerName.length > MCP_HEADER_NAME_MAX) {
		headerNameProblem = `Header name must be ${MCP_HEADER_NAME_MAX} characters or fewer.`
	} else if (!MCP_HEADER_NAME_PATTERN.test(headerName)) {
		headerNameProblem =
			'Use HTTP header name characters only: letters, digits, and ! # $ % & * + - . ^ _ ` | ~.'
	}
	const secretProblem = !input.secret
		? 'Enter the secret value.'
		: /[\r\n]/.test(input.secret)
			? 'The secret must be a single line.'
			: null
	return { headerName: headerNameProblem, secret: secretProblem }
}

/** Form state when a server's status loads (or after it is cleared). The secret is always blank. */
export function initialMcpHeaderSecretForm(
	status: Pick<McpHeaderSecretStatus, 'configured' | 'headerName'> | null | undefined,
	suggestedHeaderName?: string,
): McpHeaderSecretFormState {
	return {
		headerName: status?.configured ? (status.headerName ?? '') : (suggestedHeaderName ?? ''),
		secret: '',
	}
}

/** Form state after a successful save: adopt the returned header name and drop the secret value. */
export function afterMcpSecretSaved(
	status: Pick<McpHeaderSecretStatus, 'configured' | 'headerName'>,
): McpHeaderSecretFormState {
	return {
		headerName: status.configured ? (status.headerName ?? '') : '',
		secret: '',
	}
}

/** Replaces any occurrence of a submitted secret in an error message before it can be shown. */
export function redactHeaderSecret(message: string, secret: string): string {
	if (!secret) return message
	return message.split(secret).join('[redacted]')
}
