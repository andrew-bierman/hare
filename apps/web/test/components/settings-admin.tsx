// Admin and usage fixtures of the agent-settings group.
import { page } from 'vitest/browser'
import { CapsMarkupDialog, GrantCreditsDialog } from '@/components/admin/admin-dialogs'
import { AdminReconcileRunsCard } from '@/components/admin/admin-reconcile-card'
import { AdminMoney, formatMarkup } from '@/components/admin/admin-types'
import { UsageLedgerCard } from '@/components/usage/usage-ledger-card'
import { UsageSummarySection } from '@/components/usage/usage-summary-section'
import type { Fixture } from './fixture'
import { ISO_DATE, LONG_ID, LONG_MODEL, LONG_NAME, LONG_WORD, many, SPACED_NAME } from './hostile'
import { APP_API } from './settings-harness'

const noop = () => {}
const AT = Date.parse(ISO_DATE)
const HUGE = 987_654_321_123_456
const query = (data: unknown) =>
	({ data, isPending: false, isError: false, isFetching: false }) as never

const org = {
	id: `org_${LONG_ID}`,
	name: LONG_NAME,
	slug: LONG_NAME.toLowerCase(),
	createdAt: AT,
	balanceMicroUsd: HUGE,
	dailyCapMicroUsd: HUGE,
	markupBps: 12_500,
	voiceEnabled: true,
	status: 'active' as const,
}

const ledgerRows = many(30, (i) => ({
	id: `led_${i}`,
	kind: i % 5 === 0 ? 'grant' : 'charge',
	microUsd: i % 5 === 0 ? HUGE : -HUGE,
	baseMicroUsd: HUGE,
	ref: LONG_ID,
	agentId: 'a',
	agentName: LONG_NAME,
	turnId: LONG_ID,
	step: 1,
	meter: i % 5 === 0 ? null : 'llm',
	model: LONG_MODEL,
	fallback: i % 2 === 0,
	credential: 'byok:mylitellm',
	costSource: 'gateway',
	adjusts: null,
	at: AT,
}))

const summary = {
	mode: 'hosted',
	balanceMicroUsd: HUGE,
	status: 'suspended',
	voiceEnabled: false,
	timezone: 'America/Argentina/ComodRivadavia',
	canManageTimezone: true,
	todayOrgSpendMicroUsd: HUGE,
	dailyCapMicroUsd: HUGE,
	todayStartMs: AT,
	todayByAgent: many(8, (i) => ({
		agentId: `agent_${i}`,
		agentName: i % 2 ? SPACED_NAME : LONG_NAME,
		spendMicroUsd: HUGE / 8,
	})),
}
const daily = {
	timeZone: summary.timezone,
	turnsToday: 123_456_789,
	lastActivityByAgent: {},
	days: many(30, (i) => ({
		date: `2026-11-${String(i + 1).padStart(2, '0')}`,
		spendMicroUsd: HUGE,
	})),
}

const summaryFixture = (state?: string, act?: Fixture['act']): Fixture => ({
	file: 'usage/usage-summary-section.tsx',
	state,
	render: () => (
		<div className="flex flex-col gap-6">
			<UsageSummarySection
				summary={query(summary)}
				daily={daily}
				updatingTimezone={false}
				onChangeTimezone={noop}
			/>
		</div>
	),
	ready: state
		? { selector: '[data-slot="popover-content"] [data-slot="command-item"]' }
		: LONG_NAME,
	act,
})

export const adminFixtures: Fixture[] = [
	{
		file: 'admin/admin-dialogs.tsx',
		state: 'grant',
		render: () => (
			<GrantCreditsDialog
				target={{ org, ref: LONG_ID }}
				amount="987654321.123456"
				pending={false}
				onAmountChange={noop}
				onClose={noop}
				onSubmit={noop}
			/>
		),
		ready: LONG_NAME,
	},
	{
		file: 'admin/admin-dialogs.tsx',
		state: 'caps',
		render: () => (
			<CapsMarkupDialog
				target={org}
				capUsd={LONG_WORD}
				markupBps="999999999"
				pending={false}
				onCapUsdChange={noop}
				onMarkupBpsChange={noop}
				onClose={noop}
				onSubmit={noop}
			/>
		),
		ready: LONG_NAME,
	},
	{
		file: 'admin/admin-reconcile-card.tsx',
		render: () => (
			<AdminReconcileRunsCard
				reconciles={query(
					many(8, (i) => ({
						id: `run_${i}`,
						at: AT,
						organizationName: i % 2 ? SPACED_NAME : LONG_NAME,
						windowStart: AT - 3_600_000,
						windowEnd: AT,
						ledgerBaseMicroUsd: HUGE,
						gatewayChecked: i % 3 !== 0,
						gatewayMicroUsd: HUGE,
						balanceDriftMicroUsd: -HUGE,
						status: i % 2 ? 'ok' : 'mismatch',
					})),
				)}
			/>
		),
		ready: LONG_NAME,
	},
	{
		file: 'admin/admin-types.tsx',
		render: () => (
			<div className="flex flex-wrap gap-2 text-sm">
				<AdminMoney microUsd={HUGE} />
				<AdminMoney microUsd={null} />
				<span>{formatMarkup(999_999_999)}</span>
			</div>
		),
		ready: 'No cap',
	},
	{
		file: 'usage/usage-ledger-card.tsx',
		render: () => (
			<UsageLedgerCard
				orgId="o"
				ledger={query({ items: ledgerRows, total: 123_456 })}
				mode={'hosted' as never}
				page={0}
				onPageChange={noop}
			/>
		),
		api: [...APP_API, [/^GET .*\/usage\/ledger/, { items: ledgerRows, total: 123_456 }]],
		ready: LONG_NAME,
	},
	summaryFixture(),
	summaryFixture('timezone list open', async () => {
		await page.getByRole('combobox').click()
	}),
]
