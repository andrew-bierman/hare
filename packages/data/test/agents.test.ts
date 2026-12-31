import { describe, expect, it, vi } from 'vitest'
import { loadAgentAccess, loadAgentTurn, loadSubAgentSummaries } from '../src/agents'
import type { Db } from '../src/index'
import { REFUSALS } from '../src/refusals'

function makeAgentTurnDb(rows: unknown[]) {
	return {
		select: () => ({
			from: () => ({
				leftJoin: () => ({
					leftJoin: () => ({
						where: () => ({
							limit: async () => rows,
						}),
					}),
				}),
			}),
		}),
	} as unknown as Db
}

describe('data/agents', () => {
	it('loadAgentTurn returns null when agent does not exist', async () => {
		await expect(loadAgentTurn(makeAgentTurnDb([]), 'missing-id')).resolves.toBeNull()
	})

	it('loadAgentTurn prioritizes org_suspended over agent_suspended and defaults voiceEnabled to true', async () => {
		const orgAndAgentSuspended = await loadAgentTurn(
			makeAgentTurnDb([
				{
					agentId: 'ag-1',
					organizationId: 'org-1',
					agentStatus: 'suspended',
					orgStatus: 'suspended',
					voiceEnabled: null,
					versionId: 'v-1',
					versionNumber: 3,
					definition: { name: 'Hare' },
				},
			]),
			'ag-1',
		)
		expect(orgAndAgentSuspended).toEqual({
			agentId: 'ag-1',
			organizationId: 'org-1',
			blocked: { code: 'org_suspended', message: REFUSALS.org_suspended },
			voiceEnabled: true,
			versionId: 'v-1',
			versionNumber: 3,
			definition: { name: 'Hare' },
		})

		const agentSuspendedOnly = await loadAgentTurn(
			makeAgentTurnDb([
				{
					agentId: 'ag-2',
					organizationId: 'org-1',
					agentStatus: 'suspended',
					orgStatus: 'active',
					voiceEnabled: false,
					versionId: null,
					versionNumber: null,
					definition: null,
				},
			]),
			'ag-2',
		)
		expect(agentSuspendedOnly?.blocked).toEqual({
			code: 'agent_suspended',
			message: REFUSALS.agent_suspended,
		})
		expect(agentSuspendedOnly?.voiceEnabled).toBe(false)

		const active = await loadAgentTurn(
			makeAgentTurnDb([
				{
					agentId: 'ag-3',
					organizationId: 'org-1',
					agentStatus: 'active',
					orgStatus: 'active',
					voiceEnabled: true,
					versionId: 'v-2',
					versionNumber: 4,
					definition: {},
				},
			]),
			'ag-3',
		)
		expect(active?.blocked).toBeNull()
	})

	it('loadAgentAccess skips joins when checkBlocked is false and reports blocked status when true', async () => {
		const leftJoin = vi.fn()
		const lightDb = {
			select: () => ({
				from: () => ({
					leftJoin,
					where: () => ({
						limit: async () => [
							{ agentId: 'ag-1', organizationId: 'org-1', activeVersionId: 'v-1' },
						],
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			loadAgentAccess(lightDb, { agentId: 'ag-1', organizationId: 'org-1' }),
		).resolves.toEqual({
			agentId: 'ag-1',
			organizationId: 'org-1',
			activeVersionId: 'v-1',
			blocked: null,
		})
		expect(leftJoin).not.toHaveBeenCalled()

		const blockedDb = {
			select: () => ({
				from: () => ({
					leftJoin: () => ({
						where: () => ({
							limit: async () => [
								{
									agentId: 'ag-2',
									organizationId: 'org-1',
									activeVersionId: null,
									agentStatus: 'suspended',
									orgStatus: 'active',
								},
							],
						}),
					}),
				}),
			}),
		} as unknown as Db

		await expect(
			loadAgentAccess(blockedDb, {
				agentId: 'ag-2',
				organizationId: 'org-1',
				checkBlocked: true,
			}),
		).resolves.toEqual({
			agentId: 'ag-2',
			organizationId: 'org-1',
			activeVersionId: null,
			blocked: { code: 'agent_suspended', message: REFUSALS.agent_suspended },
		})

		const missingDb = {
			select: () => ({
				from: () => ({
					where: () => ({
						limit: async () => [],
					}),
				}),
			}),
		} as unknown as Db
		await expect(
			loadAgentAccess(missingDb, { agentId: 'missing', organizationId: 'org-1' }),
		).resolves.toBeNull()
	})

	it('loadSubAgentSummaries short-circuits on empty input and maps status and description', async () => {
		const selectMock = vi.fn()
		await expect(
			loadSubAgentSummaries({ select: selectMock } as unknown as Db, []),
		).resolves.toEqual([])
		expect(selectMock).not.toHaveBeenCalled()

		const selectedColumns: Record<string, unknown>[] = []
		const db = {
			select: (columns: Record<string, unknown>) => {
				selectedColumns.push(columns)
				return {
					from: () => ({
						leftJoin: () => ({
							leftJoin: () => ({
								where: async () => [
									{
										agentId: 'sub-1',
										organizationId: 'org-1',
										name: 'Researcher',
										status: 'active',
										orgStatus: 'active',
										description: 'Finds docs',
									},
									{
										agentId: 'sub-2',
										organizationId: 'org-1',
										name: 'Reviewer',
										status: 'active',
										orgStatus: 'suspended',
										description: 123,
									},
								],
							}),
						}),
					}),
				}
			},
		} as unknown as Db

		await expect(loadSubAgentSummaries(db, ['sub-1', 'sub-2'])).resolves.toEqual([
			{
				agentId: 'sub-1',
				organizationId: 'org-1',
				name: 'Researcher',
				status: 'active',
				description: 'Finds docs',
			},
			{
				agentId: 'sub-2',
				organizationId: 'org-1',
				name: 'Reviewer',
				status: 'suspended',
				description: '',
			},
		])
		expect(selectedColumns[0]).not.toHaveProperty('definition')
		expect(selectedColumns[0]).toHaveProperty('description')
	})
})
