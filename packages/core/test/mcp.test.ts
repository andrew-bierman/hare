import * as data from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { getMcpConnectionsOp } from '../src/mcp'
import type { Principal } from '../src/operation'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: async () => false,
	}
}

describe('getMcpConnectionsOp', () => {
	it('rejects non-members, missing/cross-org agents, and unconfigured readMcpConnections', async () => {
		const fakeDb = {} as data.Db

		await expect(
			getMcpConnectionsOp.run({ db: fakeDb, principal: makePrincipal() }, { agentId: 'ag-1' }),
		).rejects.toMatchObject({ status: 'FORBIDDEN' })

		const spy = vi.spyOn(data, 'loadAgentTurn').mockResolvedValueOnce(null)
		try {
			await expect(
				getMcpConnectionsOp.run(
					{ db: fakeDb, principal: makePrincipal(), org: { id: 'org-1', role: 'member' } },
					{ agentId: 'ag-missing' },
				),
			).rejects.toMatchObject({ status: 'NOT_FOUND' })
		} finally {
			spy.mockRestore()
		}

		const crossOrgSpy = vi.spyOn(data, 'loadAgentTurn').mockResolvedValueOnce({
			agentId: 'ag-2',
			organizationId: 'org-other',
			blocked: null,
			voiceEnabled: true,
			versionId: null,
			versionNumber: null,
			definition: null,
		})
		try {
			await expect(
				getMcpConnectionsOp.run(
					{ db: fakeDb, principal: makePrincipal(), org: { id: 'org-1', role: 'member' } },
					{ agentId: 'ag-2' },
				),
			).rejects.toMatchObject({ status: 'NOT_FOUND' })
		} finally {
			crossOrgSpy.mockRestore()
		}

		const unconfiguredSpy = vi.spyOn(data, 'loadAgentTurn').mockResolvedValueOnce({
			agentId: 'ag-1',
			organizationId: 'org-1',
			blocked: null,
			voiceEnabled: true,
			versionId: 'v-1',
			versionNumber: 1,
			definition: {},
		})
		try {
			await expect(
				getMcpConnectionsOp.run(
					{ db: fakeDb, principal: makePrincipal(), org: { id: 'org-1', role: 'member' } },
					{ agentId: 'ag-1' },
				),
			).rejects.toMatchObject({ status: 'BAD_REQUEST' })
		} finally {
			unconfiguredSpy.mockRestore()
		}
	})

	it('maps server states into needsSignIn without leaking auth URLs', async () => {
		const fakeDb = {} as data.Db
		const spy = vi.spyOn(data, 'loadAgentTurn').mockResolvedValueOnce({
			agentId: 'ag-1',
			organizationId: 'org-1',
			blocked: null,
			voiceEnabled: true,
			versionId: 'v-1',
			versionNumber: 1,
			definition: {},
		})
		const readMcpConnections = vi.fn(async () => ({
			servers: [
				{
					name: 'github',
					url: 'https://mcp.github.com',
					state: 'authenticating' as const,
					error: null,
				},
				{ name: 'linear', url: 'https://mcp.linear.app', state: 'ready' as const, error: null },
				{
					name: 'local',
					url: 'http://127.0.0.1',
					state: 'rejected' as const,
					error: 'Refused URL',
				},
			],
		}))

		try {
			const out = await getMcpConnectionsOp.run(
				{
					db: fakeDb,
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'member' },
					readMcpConnections,
				},
				{ agentId: 'ag-1' },
			)

			expect(readMcpConnections).toHaveBeenCalledWith({
				orgId: 'org-1',
				agentId: 'ag-1',
				userId: 'user-1',
			})
			expect(out).toEqual({
				servers: [
					{
						name: 'github',
						url: 'https://mcp.github.com',
						state: 'authenticating',
						needsSignIn: true,
						error: null,
					},
					{
						name: 'linear',
						url: 'https://mcp.linear.app',
						state: 'ready',
						needsSignIn: false,
						error: null,
					},
					{
						name: 'local',
						url: 'http://127.0.0.1',
						state: 'rejected',
						needsSignIn: false,
						error: 'Refused URL',
					},
				],
			})
		} finally {
			spy.mockRestore()
		}
	})
})
