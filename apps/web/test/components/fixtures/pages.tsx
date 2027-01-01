// Public, sign-in, home and fallback screens.
import { page, userEvent } from 'vitest/browser'
import { AdminEmailSignInCard } from '@/components/admin-email-sign-in-card'
import { DailyBarChart } from '@/components/daily-bar-chart'
import { EmailSignInForm } from '@/components/email-sign-in-form'
import { HomeDashboard } from '@/components/home-dashboard'
import { LandingPage } from '@/components/landing-page'
import { LedgerList, type LedgerRow } from '@/components/ledger-list'
import { LoadError } from '@/components/load-error'
import { LoginForm } from '@/components/login-form'
import { NoAgentsEmpty } from '@/components/no-agents-empty'
import { ErrorPage, NotFoundPage, SectionErrorBoundary } from '@/components/route-fallbacks'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import { formatCount } from '@/lib/activity'
import { ISO_DATE, LONG_EMAIL, LONG_ID, LONG_MODEL, LONG_NAME, LONG_SENTENCE } from '../hostile'
import { LONG_TOOL, LONG_URL, many, SPACED_NAME } from '../hostile'
import type { Fixture } from '../fixture'
import { inPage, inShell } from './in-shell'

const at = Date.parse(ISO_DATE)

const run = (index: number) => ({
	id: `run_${index}`,
	agentId: `a${index}`,
	agentName: index % 2 ? SPACED_NAME : LONG_NAME,
	trigger: (['chat', 'voice', 'api', 'schedule', 'webhook', 'sub_agent'] as const)[index % 6],
	status: (['completed', 'error', 'aborted', 'interrupted'] as const)[index % 4],
	model: LONG_MODEL,
	startedAt: at - index * 3_600_000,
	endedAt: at,
	durationMs: 98_765_432,
	tokens: 987_654_321,
	toolCalls: 1234,
	toolFailures: 12,
})

const activity = {
	timeZone: 'America/Argentina/Buenos_Aires',
	days: 7,
	daily: many(7, (i) => ({ date: `2026-12-${20 + i}`, tokens: 987_654_321, runs: 123_456 })),
	live: many(2, (i) => ({ ...run(i), id: `live_${i}`, status: 'running', endedAt: null })),
	recent: many(8, run),
	totals: {
		runs: 987_654,
		completed: 900_000,
		failed: 80_000,
		stopped: 7_654,
		medianDurationMs: 98_765_432,
		inputTokens: 987_654_321,
		outputTokens: 987_654_321,
		toolCalls: 1_234_567,
		toolFailures: 12_345,
	},
	topAgents: many(4, (i) => ({
		agentId: `a${i}`,
		agentName: i % 2 ? SPACED_NAME : LONG_NAME,
		runs: 123_456,
		failed: 1234,
		tokens: 987_654_321,
		lastRunAt: at,
	})),
	tools: many(5, (i) => ({
		tool: `${LONG_TOOL}_${i}`,
		server: i % 2 ? LONG_NAME : null,
		calls: 123_456,
		failures: 1234,
	})),
	triggers: many(3, (i) => ({
		agentId: `a${i}`,
		agentName: LONG_NAME,
		kind: i % 2 ? 'schedule' : 'webhook',
		runs: 123_456,
		failed: i === 0 ? 1234 : 0,
		lastRunAt: at,
		enabled: true,
		lastDelivery: i % 2 ? null : 'rejected',
		lastRejectedAt: i % 2 ? null : at,
		lastRejectionReason: i % 2 ? null : 'member_left',
	})),
}

const days = many(30, (i) => ({
	date: `2026-12-${String(i + 1).padStart(2, '0')}`,
	spendMicroUsd: 123_456_789_000,
}))

const summary = {
	mode: 'hosted',
	status: 'suspended',
	balanceMicroUsd: 987_654_321_000,
	todayOrgSpendMicroUsd: 123_456_789_000,
	dailyCapMicroUsd: 999_999_999_000,
}

const homeApi: Fixture['api'] = [
	[/^GET .*\/agents\/options/, { templates: [], models: [], byokModels: [] }],
	[
		/^GET .*\/orgs\/o\/agents(\?|$)/,
		{
			role: 'owner',
			agents: many(8, (i) => ({
				id: `a${i}`,
				name: i % 2 ? SPACED_NAME : LONG_NAME,
				status: 'active',
				modelId: LONG_MODEL,
			})),
		},
	],
	[/^GET .*\/activity/, activity],
	[/^GET .*\/usage\/daily/, { days, lastActivityByAgent: {} }],
	[/^GET .*\/usage(\?|$)/, summary],
]

const ledgerRows: LedgerRow[] = many(5, (i) => ({
	id: `led_${i}`,
	kind: i === 0 ? 'grant' : 'charge',
	microUsd: i === 0 ? 987_654_321_000 : -123_456_789_000,
	baseMicroUsd: null,
	ref: LONG_ID,
	agentId: 'a',
	agentName: i % 2 ? SPACED_NAME : LONG_NAME,
	turnId: LONG_ID,
	step: 1,
	meter: 'llm',
	model: LONG_MODEL,
	fallback: true,
	credential: `byok:${LONG_NAME}`,
	costSource: 'catalog',
	adjusts: null,
	at,
}))

const price = { input: 123_456_789, cachedInput: 12_345_678, output: 987_654_321 }
const voice = (kind: 'tts' | 'stt') => ({
	id: `${LONG_MODEL}-${kind}`,
	label: SPACED_NAME,
	kind,
	price: { 'per 1k characters': 123_456, 'per audio minute of input': 987_654 },
})

/** The sign-in route's centred column. */
const signInPage = (children: React.ReactNode) => (
	<div className="-m-4 flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
		<div className="flex w-full max-w-sm flex-col gap-6">{children}</div>
	</div>
)

async function sendEmailLink() {
	await page.getByRole('button', { name: 'Continue with email' }).click()
	await userEvent.fill(page.getByRole('textbox', { name: 'Email' }), LONG_EMAIL)
	await page.getByRole('button', { name: 'Email me a sign-in link' }).click()
}

function Throws(): never {
	throw new Error(`Socket closed while loading ${LONG_URL}`)
}

export const fixtures: Fixture[] = [
	{
		file: 'admin-email-sign-in-card.tsx',
		render: () => inPage(<AdminEmailSignInCard />),
		api: [
			[
				/^GET .*\/admin\/email-sign-in/,
				{ available: true, switchOn: true, canSwitch: true, linkMinutes: 1440 },
			],
		],
		ready: 'for 1440 minutes',
	},
	{
		file: 'email-sign-in-form.tsx',
		state: 'sent',
		render: () =>
			signInPage(<EmailSignInForm callbackURL="/" errorCallbackURL="/" linkMinutes={10} />),
		api: [[/^POST .*\/sign-in\/magic-link/, { status: true }]],
		act: sendEmailLink,
		ready: LONG_EMAIL,
	},
	{
		file: 'email-sign-in-form.tsx',
		state: 'error',
		render: () =>
			signInPage(<EmailSignInForm callbackURL="/" errorCallbackURL="/" linkMinutes={10} />),
		api: [[/^POST .*\/sign-in\/magic-link/, { message: LONG_SENTENCE }, 400]],
		act: sendEmailLink,
		ready: LONG_URL,
	},
	{
		file: 'login-form.tsx',
		state: 'server error',
		render: () =>
			signInPage(
				<LoginForm
					error="github_not_allowed"
					appleConfigured
					emailPasswordEnabled
					emailLinkEnabled
				/>,
			),
		api: [[/^POST .*\/sign-in\/email/, { message: LONG_SENTENCE }, 401]],
		act: async () => {
			await userEvent.fill(page.getByRole('textbox', { name: 'Email' }), LONG_EMAIL)
			await userEvent.fill(page.getByLabelText('Password'), 'correct horse battery')
			await page.getByRole('button', { name: 'Sign in', exact: true }).first().click()
		},
		ready: LONG_URL,
	},
	{
		file: 'landing-page.tsx',
		render: () => (
			<div className="-m-4">
				<LandingPage
					data={{
						launched: true,
						markupBps: 13_333,
						chat: many(4, (i) => ({
							id: `${LONG_MODEL}-${i}`,
							label: i % 2 ? SPACED_NAME : LONG_NAME,
							kind: 'chat' as const,
							price,
						})),
						tts: [voice('tts')],
						stt: [voice('stt')],
					}}
				/>
			</div>
		),
		ready: LONG_MODEL,
	},
	{
		file: 'home-dashboard.tsx',
		render: () => inShell(<HomeDashboard orgId="o" />),
		api: homeApi,
		ready: { selector: '.recharts-bar-rectangle' },
	},
	{
		file: 'daily-bar-chart.tsx',
		render: () =>
			inPage(
				<DailyBarChart
					title="Token activity"
					description="987.7M in · 987.7M out (America/Argentina/Buenos_Aires days)"
					valueName="Tokens"
					data={days.map((day) => ({
						date: day.date,
						value: 987_654_321_000,
						label: '987,654,321,000 tokens',
						note: '123,456 runs',
					}))}
					formatTick={formatCount}
				/>,
			),
		ready: { selector: '.recharts-bar-rectangle' },
	},
	{
		file: 'ledger-list.tsx',
		render: () =>
			inPage(
				<LedgerList
					rows={ledgerRows}
					mode="hosted"
					modelLabels={new Map([[LONG_MODEL, LONG_NAME]])}
				/>,
			),
		ready: LONG_NAME,
	},
	{
		file: 'load-error.tsx',
		render: () =>
			inPage(
				<LoadError
					title="Could not load dashboard"
					query={{ error: new Error(LONG_SENTENCE), isFetching: true, refetch: () => {} }}
				/>,
			),
		ready: LONG_URL,
	},
	{
		file: 'route-fallbacks.tsx',
		state: 'not found',
		render: () => inShell(<NotFoundPage />),
		ready: 'Page not found',
	},
	{
		file: 'route-fallbacks.tsx',
		state: 'error page',
		render: () => inShell(<ErrorPage error={new Error(LONG_SENTENCE)} reset={() => {}} />),
		ready: LONG_URL,
	},
	{
		file: 'route-fallbacks.tsx',
		state: 'section error',
		render: () =>
			inPage(
				<SectionErrorBoundary title="Could not load scheduled tasks">
					<Throws />
				</SectionErrorBoundary>,
			),
		act: async () => {
			await page.getByText('Details').click()
		},
		ready: LONG_URL,
	},
	{
		file: 'no-agents-empty.tsx',
		render: () => inPage(<NoAgentsEmpty orgId="o" canCreate />),
		ready: 'No agents yet',
	},
	{
		file: 'site-header.tsx',
		render: () =>
			inShell(
				<SiteHeader title={`${LONG_NAME} workflows`}>
					<Button size="sm">Create invite link</Button>
				</SiteHeader>,
			),
		ready: LONG_NAME,
	},
]
