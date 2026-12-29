import type { Db } from '@hare/data'
import { describe, expect, it } from 'vitest'
import {
	isMcpExcludedOperation,
	listConnectedAppsOp,
	MCP_EXCLUDED_OPERATIONS,
	mcpAnnotationsForOperation,
	mcpScopeForOperation,
} from '../src/oauth-clients'
import type { Principal } from '../src/operation'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: async () => false,
	}
}

describe('oauth-clients MCP helpers', () => {
	it('classifies excluded operations and derives scopes from permission and mutability', () => {
		for (const name of MCP_EXCLUDED_OPERATIONS) {
			expect(isMcpExcludedOperation({ name })).toBe(true)
		}
		expect(isMcpExcludedOperation({ name: 'listAgents' })).toBe(false)

		expect(mcpScopeForOperation({ permission: { kind: 'platformAdmin' }, mutates: false })).toBe(
			'hare:admin',
		)
		expect(mcpScopeForOperation({ permission: { kind: 'org' }, mutates: true })).toBe('hare:write')
		expect(mcpScopeForOperation({ permission: { kind: 'user' }, mutates: false })).toBe('hare:read')
	})

	it('derives MCP tool annotations for read, write, idempotent, and destructive operations', () => {
		expect(
			mcpAnnotationsForOperation({
				name: 'listAgents',
				mutates: false,
				http: { method: 'GET', path: '/agents' },
			}),
		).toEqual({
			title: 'listAgents',
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		})

		expect(
			mcpAnnotationsForOperation({
				name: 'createAgent',
				mutates: true,
				http: { method: 'POST', path: '/agents' },
			}),
		).toEqual({
			title: 'createAgent',
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: false,
		})

		expect(
			mcpAnnotationsForOperation({
				name: 'deleteAgentFile',
				mutates: true,
				http: { method: 'DELETE', path: '/agents/:id/files/:fileId' },
			}),
		).toEqual({
			title: 'deleteAgentFile',
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: true,
			openWorldHint: false,
		})

		expect(
			mcpAnnotationsForOperation({
				name: 'cancelWorkflowRun',
				mutates: true,
				http: { method: 'POST', path: '/workflows/:runId/cancel' },
			}).destructiveHint,
		).toBe(true)
	})

	it('listConnectedAppsOp normalizes JSON-array, whitespace, and malformed scopes', async () => {
		const ts = new Date(1_700_000_000_000)
		const db = {
			select: () => ({
				from: () => ({
					leftJoin: () => ({
						leftJoin: () => ({
							where: () => ({
								orderBy: async () => [
									{
										consentId: 'c-1',
										clientId: 'cl-1',
										clientName: 'Claude',
										clientUri: 'https://claude.ai',
										clientIcon: null,
										clientDisabled: null,
										scopes: '["hare:read","hare:write"]',
										organizationId: 'org-1',
										organizationName: 'Acme',
										createdAt: ts,
										updatedAt: ts,
									},
									{
										consentId: 'c-2',
										clientId: 'cl-2',
										clientName: 'CLI',
										clientUri: null,
										clientIcon: null,
										clientDisabled: true,
										scopes: 'hare:read   hare:admin',
										organizationId: null,
										organizationName: null,
										createdAt: ts,
										updatedAt: ts,
									},
									{
										consentId: 'c-3',
										clientId: 'cl-3',
										clientName: null,
										clientUri: null,
										clientIcon: null,
										clientDisabled: false,
										scopes: '[bad-json',
										organizationId: null,
										organizationName: null,
										createdAt: ts,
										updatedAt: ts,
									},
								],
							}),
						}),
					}),
				}),
			}),
		} as unknown as Db

		const out = await listConnectedAppsOp.run({ db, principal: makePrincipal() }, undefined)
		expect(out.apps).toHaveLength(3)
		expect(out.apps[0]).toMatchObject({
			consentId: 'c-1',
			clientDisabled: false,
			scopes: ['hare:read', 'hare:write'],
			createdAt: ts.toISOString(),
		})
		expect(out.apps[1]).toMatchObject({
			consentId: 'c-2',
			clientDisabled: true,
			scopes: ['hare:read', 'hare:admin'],
		})
		expect(out.apps[2]?.scopes).toEqual(['[bad-json'])
	})
})
