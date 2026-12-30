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
	agentRows?: Array<{ organizationId: string; memberRole?: string | null }>
	memberRows?: Array<{ role: string }>
}) {
	const insertedValues: unknown[] = []
	let selectCount = 0
	const makeChain = () => {
		const chain = {
			from: () => chain,
			leftJoin: () => chain,
			where: () => chain,
			limit: async () => {
				selectCount += 1
				return selectCount === 1 ? (options.agentRows ?? []) : (options.memberRows ?? [])
			},
		}
		return chain
	}
	const db = {
		select: () => makeChain(),
		insert: () => ({
			values: vi.fn(async (val: unknown) => {
				insertedValues.push(val)
			}),
		}),
	} as unknown as Db

	return { db, insertedValues, getSelectCount: () => selectCount }
}

describe('reportMessageOp', () => {
	it('resolves org and membership in a single joined query for agent conversations and inserts the content report', async () => {
		const { db, insertedValues, getSelectCount } = makeReportDb({
			agentRows: [{ organizationId: 'org-agent', memberRole: 'member' }],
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

		expect(getSelectCount()).toBe(1)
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

		const { db: nonMemberAgentDb } = makeReportDb({
			agentRows: [{ organizationId: 'org-agent', memberRole: null }],
		})
		await expect(
			reportMessageOp.run(
				{ db: nonMemberAgentDb, principal: makePrincipal({ activeOrganizationId: 'org-active' }) },
				{ messageId: 'msg-1', conversationId: 'ag-1', reason: 'other' },
			),
		).rejects.toMatchObject({ status: 'FORBIDDEN' })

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
			agentRows: [{ organizationId: 'org-other', memberRole: 'member' }],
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
