// MCP OAuth scope catalog, tool scope/annotation helpers, and connected-app operations.
import {
	oauthAccessToken,
	oauthClient,
	oauthConsent,
	oauthRefreshToken,
	organization,
} from '@hare/data/auth-schema'
import { and, desc, eq, isNull } from 'drizzle-orm'
import * as z from 'zod'
import { defineOperation, type Operation, OperationError, type Principal } from './operation'
import {
	isMcpScope,
	MCP_SCOPE_CATALOG,
	MCP_SCOPES,
	type McpScope,
	type McpScopeInfo,
} from './schemas'

export { isMcpScope, MCP_SCOPE_CATALOG, MCP_SCOPES, type McpScope, type McpScopeInfo }

/** Operations intentionally excluded from `/mcp` (credential minting & consent management). */
export const MCP_EXCLUDED_OPERATIONS: ReadonlySet<string> = new Set([
	'createConnectToken',
	'revokeConnectedApp',
	'unlinkAccount',
	'deleteAccount',
])

export function isMcpExcludedOperation(op: Pick<Operation, 'name'>): boolean {
	return MCP_EXCLUDED_OPERATIONS.has(op.name)
}

export function mcpScopeForOperation(op: Pick<Operation, 'permission' | 'mutates'>): McpScope {
	if (op.permission.kind === 'platformAdmin') return 'hare:admin'
	if (op.mutates) return 'hare:write'
	return 'hare:read'
}

export function mcpAnnotationsForOperation(op: Pick<Operation, 'name' | 'mutates' | 'http'>) {
	const destructive =
		op.http.method === 'DELETE' || op.name === 'setOrgSuspended' || op.name === 'cancelWorkflowRun'
	const idempotent =
		!op.mutates ||
		op.http.method === 'PUT' ||
		op.http.method === 'PATCH' ||
		op.http.method === 'DELETE'
	return {
		title: op.name,
		readOnlyHint: !op.mutates,
		destructiveHint: destructive,
		idempotentHint: idempotent,
		openWorldHint: false,
	}
}

export const ConnectedAppSchema = z.object({
	consentId: z.string(),
	clientId: z.string(),
	clientName: z.string().nullable(),
	clientUri: z.string().nullable(),
	clientIcon: z.string().nullable(),
	clientDisabled: z.boolean(),
	scopes: z.array(z.string()),
	organizationId: z.string().nullable(),
	organizationName: z.string().nullable(),
	createdAt: z.string(),
	updatedAt: z.string(),
})

export const ConnectedAppsOutput = z.object({
	apps: z.array(ConnectedAppSchema),
})

export const ConsentIdInput = z.object({
	consentId: z.string().min(1),
})

export const RevokedConnectedAppOutput = z.object({
	revoked: z.boolean(),
	consentId: z.string(),
})

const WHITESPACE_RE = /\s+/

function normalizeScopes(raw: unknown): string[] {
	if (Array.isArray(raw)) return raw.filter((s): s is string => typeof s === 'string')
	if (typeof raw === 'string') {
		const trimmed = raw.trim()
		if (!trimmed) return []
		if (trimmed.startsWith('[')) {
			try {
				const parsed = JSON.parse(trimmed)
				if (Array.isArray(parsed)) return parsed.filter((s): s is string => typeof s === 'string')
			} catch {
				// fall through to whitespace split
			}
		}
		return trimmed.split(WHITESPACE_RE).filter(Boolean)
	}
	return []
}

/** Limits consents to the org an org-restricted token was granted for. */
const withinScope = (principal: Principal) =>
	principal.scopedOrganizationId
		? eq(oauthConsent.referenceId, principal.scopedOrganizationId)
		: undefined

export const listConnectedAppsOp = defineOperation({
	name: 'listConnectedApps',
	summary: 'List connected OAuth applications granted by the signed-in user',
	permission: { kind: 'user' },
	mutates: false,
	http: { method: 'GET', path: '/me/connected-apps' },
	input: z.void(),
	output: ConnectedAppsOutput,
	run: async ({ db, principal }) => {
		const rows = await db
			.select({
				consentId: oauthConsent.id,
				clientId: oauthConsent.clientId,
				clientName: oauthClient.name,
				clientUri: oauthClient.uri,
				clientIcon: oauthClient.icon,
				clientDisabled: oauthClient.disabled,
				scopes: oauthConsent.scopes,
				organizationId: oauthConsent.referenceId,
				organizationName: organization.name,
				createdAt: oauthConsent.createdAt,
				updatedAt: oauthConsent.updatedAt,
			})
			.from(oauthConsent)
			.leftJoin(oauthClient, eq(oauthConsent.clientId, oauthClient.clientId))
			.leftJoin(organization, eq(oauthConsent.referenceId, organization.id))
			.where(and(eq(oauthConsent.userId, principal.user.id), withinScope(principal)))
			.orderBy(desc(oauthConsent.updatedAt))

		return {
			apps: rows.map((row) => ({
				consentId: row.consentId,
				clientId: row.clientId,
				clientName: row.clientName ?? null,
				clientUri: row.clientUri ?? null,
				clientIcon: row.clientIcon ?? null,
				clientDisabled: Boolean(row.clientDisabled),
				scopes: normalizeScopes(row.scopes),
				organizationId: row.organizationId ?? null,
				organizationName: row.organizationName ?? null,
				createdAt: row.createdAt.toISOString(),
				updatedAt: row.updatedAt.toISOString(),
			})),
		}
	},
})

export const revokeConnectedAppOp = defineOperation({
	name: 'revokeConnectedApp',
	summary: 'Revoke a connected OAuth application and invalidate its refresh and access tokens',
	permission: { kind: 'user' },
	mutates: true,
	http: { method: 'DELETE', path: '/me/connected-apps/:consentId' },
	input: ConsentIdInput,
	output: RevokedConnectedAppOutput,
	run: async ({ db, principal, now }, input) => {
		const [consent] = await db
			.select({
				id: oauthConsent.id,
				clientId: oauthConsent.clientId,
				referenceId: oauthConsent.referenceId,
			})
			.from(oauthConsent)
			.where(
				and(
					eq(oauthConsent.id, input.consentId),
					eq(oauthConsent.userId, principal.user.id),
					withinScope(principal),
				),
			)
			.limit(1)

		if (!consent) {
			throw new OperationError('NOT_FOUND', 'Connected application not found.')
		}

		const revokedAt = new Date(now ? now() : Date.now())
		const refreshScope = consent.referenceId
			? and(
					eq(oauthRefreshToken.userId, principal.user.id),
					eq(oauthRefreshToken.clientId, consent.clientId),
					eq(oauthRefreshToken.referenceId, consent.referenceId),
					isNull(oauthRefreshToken.revoked),
				)
			: and(
					eq(oauthRefreshToken.userId, principal.user.id),
					eq(oauthRefreshToken.clientId, consent.clientId),
					isNull(oauthRefreshToken.revoked),
				)
		const accessScope = consent.referenceId
			? and(
					eq(oauthAccessToken.userId, principal.user.id),
					eq(oauthAccessToken.clientId, consent.clientId),
					eq(oauthAccessToken.referenceId, consent.referenceId),
				)
			: and(
					eq(oauthAccessToken.userId, principal.user.id),
					eq(oauthAccessToken.clientId, consent.clientId),
				)

		await db.batch([
			db.update(oauthRefreshToken).set({ revoked: revokedAt }).where(refreshScope),
			db.delete(oauthAccessToken).where(accessScope),
			db
				.delete(oauthConsent)
				.where(and(eq(oauthConsent.id, consent.id), eq(oauthConsent.userId, principal.user.id))),
		])

		return { revoked: true, consentId: consent.id }
	},
})
