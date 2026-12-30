import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { PushNotificationsCard } from '@/components/push-notifications'
import { SiteHeader } from '@/components/site-header'
import { Button } from '@/components/ui/button'
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { UsageLedgerCard } from '@/components/usage/usage-ledger-card'
import { UsageSummarySection } from '@/components/usage/usage-summary-section'
import { byokCredentialCount, isByokLedgerEntry } from '@/lib/byok-keys-ui'
import { prefetchOnClient } from '@/lib/route-prefetch'
import {
	dailySpendQuery,
	ledgerEntriesQuery,
	saveOrgTimezoneRequest,
	USAGE_LEDGER_PAGE_SIZE,
	usageSummaryQuery,
} from '@/lib/usage'

export const Route = createFileRoute('/_app/usage')({
	head: () => ({ meta: [{ title: 'Usage · Hare' }] }),
	loader: ({ context: { queryClient, session } }) => {
		const orgId = session.session.activeOrganizationId
		if (!orgId) return null
		const firstPage = { page: 0, pageSize: USAGE_LEDGER_PAGE_SIZE }
		return Promise.all([
			prefetchOnClient({ queryClient, query: usageSummaryQuery(orgId) }),
			prefetchOnClient({ queryClient, query: dailySpendQuery(orgId) }),
			prefetchOnClient({ queryClient, query: ledgerEntriesQuery(orgId, firstPage) }),
		])
	},
	component: UsagePage,
})

function UsagePage() {
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const [page, setPage] = useState(0)
	const queryClient = useQueryClient()
	const summary = useQuery(usageSummaryQuery(orgId))
	const daily = useQuery(dailySpendQuery(orgId))
	const ledger = useQuery(ledgerEntriesQuery(orgId, { page, pageSize: USAGE_LEDGER_PAGE_SIZE }))
	const mode = summary.data?.mode
	const updateTimezone = useMutation({
		mutationFn: (timezone: string) => saveOrgTimezoneRequest(orgId, { timezone }),
		onSuccess: async (_, timezone) => {
			await queryClient.invalidateQueries({ queryKey: usageSummaryQuery(orgId).queryKey })
			toast.success(`Spend-day timezone set to ${timezone}`)
		},
		onError: (error) => toast.error(error.message),
	})

	const byokCount = useMemo(
		() =>
			ledger.data && ledger.data.items.some(isByokLedgerEntry)
				? byokCredentialCount(ledger.data.items)
				: null,
		[ledger.data],
	)

	return (
		<>
			<SiteHeader title="Usage" />
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<UsageSummarySection
					summary={summary}
					daily={daily.data}
					updatingTimezone={updateTimezone.isPending}
					onChangeTimezone={(tz) => {
						if (tz !== summary.data?.timezone) updateTimezone.mutate(tz)
					}}
				/>

				<UsageLedgerCard
					orgId={orgId}
					ledger={ledger}
					mode={mode}
					page={page}
					onPageChange={setPage}
				/>

				<div className={byokCount !== null ? 'grid gap-4 md:grid-cols-2' : undefined}>
					<Card>
						<CardHeader>
							<CardTitle>Provider keys</CardTitle>
							<CardDescription>Run models on your own provider keys or gateways.</CardDescription>
							<CardAction>
								<Button variant="outline" size="sm" asChild>
									<Link to="/provider-keys">Manage keys</Link>
								</Button>
							</CardAction>
						</CardHeader>
					</Card>
					{byokCount !== null ? (
						<Card>
							<CardHeader>
								<CardDescription>Usage on your own keys (this page)</CardDescription>
								<CardTitle className="text-2xl tabular-nums">{byokCount}</CardTitle>
							</CardHeader>
							<CardContent className="text-muted-foreground text-xs">
								<span>
									Model steps that ran on your own provider keys or gateways. Hare does not bill
									these: your provider does.
								</span>
							</CardContent>
						</Card>
					) : null}
				</div>

				<PushNotificationsCard />
			</div>
		</>
	)
}
