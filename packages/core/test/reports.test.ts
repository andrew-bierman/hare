import type { Db } from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import { OperationError, type Principal } from '../src/operation'
import { reportMessageOp } from '../src/reports'

function makePrincipal(overrides: Partial<Principal> = {}): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		activeOrganizationId: 'org-active',
		isPlatformAdmin: async () => false,
		...overrides,
	}
}

function makeReportDb(options: {
	agentRows?: Array<{ organizationId: string }>
	memberRows?: Array<{ role: string }>
}) {
	const insertedValues: unknown[] = []
	let selectCall = 0
	const db = {
		select: () => ({
			from: () => ({
				where: () => ({
					limit: async () => {
						selectCall += 1
						return selectCall === 1 ? (options.agentRows ?? []) : (options.memberRows ?? [])
					},
				}),
			}),
		}),
		insert: () => ({
			values: vi.fn(async (val: unknown) => {
				insertedValues.push(val)
			}),
		}),
	} as unknown as Db

	return { db, insertedValues }
}

describe('reportMessageOp', () => {
	it('resolves org from agent, checks membership, and inserts the content report', async () => {
		const { db, insertedValues } = makeReportDb({
			agentRows: [{ organizationId: 'org-agent' }],
			memberRows: [{ role: 'member' }],
		})

		const out = await reportMessageOp.run(
			{
				db,
				principal: makePrincipal({ activeOrganizationId: 'org-active' }),
				now: () => 1_700_000_000_000,
			},
			{
				messageId: 'msg-1',
				conversationId: 'ag-1',
				reason: 'other',
				details: '',
			},
		)

		expect(out).toMatchObject({
			status: 'open',
			messageId: 'msg-1',
			conversationId: 'ag-1',
			createdAt: '2023-11-14T22:13:20.000Z',
		})
		expect(out.id).toBeTruthy()
		expect(insertedValues).toHaveLength(1)
		expect(insertedValues[0]).toMatchObject({
			organizationId: 'org-agent',
			reporterId: 'user-1',
			conversationId: 'ag-1',
			messageId: 'msg-1',
			reason: 'other',
			details: null,
			status: 'open',
		})
	})

	it('falls back to activeOrganizationId and rejects missing org or non-member', async () => {
		const { db: noOrgDb } = makeReportDb({ agentRows: [] })
		await expect(
			reportMessageOp.run(
				{ db: noOrgDb, principal: makePrincipal({ activeOrganizationId: null }) },
				{ messageId: 'msg-1', agentId: 'conv-1', reason: 'other' },
			),
		).rejects.toMatchObject({
			status: 'BAD_REQUEST',
			message: 'An active organization is required to report a message.',
		})

		const { db: nonMemberDb } = makeReportDb({ agentRows: [], memberRows: [] })
		await expect(
			reportMessageOp.run(
				{ db: nonMemberDb, principal: makePrincipal({ activeOrganizationId: 'org-active' }) },
				{ messageId: 'msg-1', agentId: 'conv-1', reason: 'other' },
			),
		).rejects.toThrow(OperationError)
	})

	it('rejects reporting against an org outside a scoped token', async () => {
		const { db } = makeReportDb({
			agentRows: [{ organizationId: 'org-other' }],
			memberRows: [{ role: 'member' }],
		})

		await expect(
			reportMessageOp.run(
				{ db, principal: makePrincipal({ scopedOrganizationId: 'org-scoped' }) },
				{ messageId: 'msg-1', conversationId: 'ag-1', reason: 'other' },
			),
		).rejects.toMatchObject({
			status: 'FORBIDDEN',
		})
	})
})
