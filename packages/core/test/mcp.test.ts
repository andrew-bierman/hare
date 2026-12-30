import type { Db } from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { getMcpConnectionsOp } from '../src/mcp'
import type { Principal } from '../src/operation'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: async () => false,
	}
}

function makeAgentLookupDb(rows: Array<{ agentId: string }>) {
	return {
		select: () => ({
			from: () => ({
				where: () => ({
					limit: async () => rows,
				}),
			}),
		}),
	} as unknown as Db
}

describe('getMcpConnectionsOp', () => {
	it('rejects non-members, missing/cross-org agents, and unconfigured readMcpConnections', async () => {
		const fakeDb = makeAgentLookupDb([])

		await expect(
			getMcpConnectionsOp.run({ db: fakeDb, principal: makePrincipal() }, { agentId: 'ag-1' }),
		).rejects.toMatchObject({ status: 'FORBIDDEN' })

		await expect(
			getMcpConnectionsOp.run(
				{
					db: makeAgentLookupDb([]),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'member' },
				},
				{ agentId: 'ag-missing' },
			),
		).rejects.toMatchObject({ status: 'NOT_FOUND' })

		await expect(
			getMcpConnectionsOp.run(
				{
					db: makeAgentLookupDb([{ agentId: 'ag-1' }]),
					principal: makePrincipal(),
					org: { id: 'org-1', role: 'member' },
				},
				{ agentId: 'ag-1' },
			),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })
	})

	it('maps server states into needsSignIn without leaking auth URLs', async () => {
		const fakeDb = makeAgentLookupDb([{ agentId: 'ag-1' }])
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
	})
})
