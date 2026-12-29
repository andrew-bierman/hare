import { describe, expect, it } from 'vitest'
import { OperationError } from '../src/operation'
import {
	AdminReconcileRunsOutput,
	EmptyInput,
	parseUsdInput,
	SetOrgCapsOutput,
	SetOrgSuspendedOutput,
	UsageSummaryOutput,
} from '../src/usage-admin-schemas'

describe('parseUsdInput', () => {
	it('parses valid USD strings up to 6 decimal places into micro-USD', () => {
		expect(parseUsdInput('0', 'Daily cap')).toBe(0)
		expect(parseUsdInput('5', 'Daily cap')).toBe(5_000_000)
		expect(parseUsdInput('12.345678', 'Grant amount')).toBe(12_345_678)
	})

	it('throws OperationError(BAD_REQUEST) with the field label on invalid USD inputs', () => {
		for (const bad of ['', '   ', '1.1234567', 'abc', 'Infinity']) {
			let caught: unknown
			try {
				parseUsdInput(bad, 'Daily cap')
			} catch (error) {
				caught = error
			}
			expect(caught).toBeInstanceOf(OperationError)
			expect((caught as OperationError).status).toBe('BAD_REQUEST')
			expect((caught as OperationError).httpStatus).toBe(400)
			expect((caught as OperationError).message).toBe(
				'Daily cap must be a valid USD amount (up to 6 decimal places).',
			)
		}
	})
})

describe('usage-admin-schemas', () => {
	it('accepts undefined for EmptyInput and rejects non-empty values', () => {
		expect(EmptyInput.safeParse(undefined).success).toBe(true)
		expect(EmptyInput.safeParse({ extra: 1 }).success).toBe(false)
	})

	it('validates UsageSummaryOutput, SetOrgCapsOutput, SetOrgSuspendedOutput, and AdminReconcileRunsOutput', () => {
		expect(
			UsageSummaryOutput.safeParse({
				organizationId: 'org-1',
				mode: 'hosted',
				balanceMicroUsd: 1_000_000,
				dailyCapMicroUsd: null,
				markupBps: 1500,
				voiceEnabled: true,
				status: 'active',
				timezone: 'America/New_York',
				canManageTimezone: true,
				todayStartMs: 1_700_000_000_000,
				todayOrgSpendMicroUsd: 250_000,
				todayByAgent: [{ agentId: 'a-1', agentName: 'Hare', spendMicroUsd: 250_000 }],
			}).success,
		).toBe(true)

		expect(
			SetOrgCapsOutput.safeParse({ ok: true, dailyCapMicroUsd: 5_000_000, markupBps: 1000 })
				.success,
		).toBe(true)
		expect(SetOrgSuspendedOutput.safeParse({ ok: true, status: 'suspended' }).success).toBe(true)
		expect(SetOrgSuspendedOutput.safeParse({ ok: true, status: 'paused' }).success).toBe(false)

		expect(
			AdminReconcileRunsOutput.safeParse([
				{
					id: 'rec-1',
					windowStart: 1000,
					windowEnd: 2000,
					organizationId: 'org-1',
					organizationName: 'Acme',
					ledgerBaseMicroUsd: 500,
					gatewayMicroUsd: 500,
					gatewayChecked: true,
					balanceDriftMicroUsd: 0,
					status: 'ok',
					at: 2001,
				},
			]).success,
		).toBe(true)
	})
})
