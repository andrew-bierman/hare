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
	// The body carries only the header name and plaintext value. The route also declares the
	// target fields in its request schema, so pass the path coordinates without echoing the secret.
	const { secret } = await secretTarget(orgId, agentId, serverName)
	return unwrap(
		await secret.put({
			agentId,
			serverName,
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
