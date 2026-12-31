import { formatMicroUsd, microUsdToUsd } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { SearchIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { AdminEmailSignInCard } from '@/components/admin-email-sign-in-card'
import { CapsMarkupDialog, GrantCreditsDialog } from '@/components/admin/admin-dialogs'
import { AdminReconcileRunsCard } from '@/components/admin/admin-reconcile-card'
import { AdminMoney, type AdminOrg, formatMarkup } from '@/components/admin/admin-types'
import { ConfirmButton } from '@/components/confirm-button'
import { LoadError } from '@/components/load-error'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import {
	adminOrgsQuery,
	adminReconcileRunsQuery,
	grantOrgCreditsRequest,
	setOrgCapsRequest,
	setOrgSuspendedRequest,
	setOrgVoiceRequest,
} from '@/lib/admin'
import { prefetchOnClient } from '@/lib/route-prefetch'

export const Route = createFileRoute('/_app/admin')({
	head: () => ({ meta: [{ title: 'Admin · Hare' }] }),
	beforeLoad: ({ context }) => {
		if (!context.isPlatformAdmin) throw redirect({ to: '/' })
	},
	loader: ({ context: { queryClient } }) =>
		Promise.all([
			prefetchOnClient({ queryClient, query: adminOrgsQuery }),
			prefetchOnClient({ queryClient, query: adminReconcileRunsQuery }),
		]),
	component: AdminPage,
})

type StatusFilter = 'all' | 'active' | 'suspended'

export function AdminOrganizationsCard({
	orgs,
	voicePending,
	suspendPending,
	onToggleVoice,
	onOpenGrant,
	onOpenCaps,
	onToggleSuspend,
}: {
	orgs: ReturnType<typeof useQuery<Awaited<ReturnType<NonNullable<typeof adminOrgsQuery.queryFn>>>>>
	voicePending: boolean
	suspendPending: boolean
	onToggleVoice: (orgId: string, enabled: boolean) => void
	onOpenGrant: (org: AdminOrg) => void
	onOpenCaps: (org: AdminOrg) => void
	onToggleSuspend: (orgId: string, suspended: boolean) => void
}) {
	const [search, setSearch] = useState('')
	const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')

	const filteredOrgs = useMemo(() => {
		const list = orgs.data ?? []
		const q = search.trim().toLowerCase()
		return list.filter((org) => {
			if (statusFilter !== 'all' && org.status !== statusFilter) return false
			if (!q) return true
			return org.name.toLowerCase().includes(q) || org.slug.toLowerCase().includes(q)
		})
	}, [orgs.data, search, statusFilter])

	return (
		<Card>
			<CardHeader>
				<CardTitle>Organizations</CardTitle>
				<CardDescription>
					Manage org balances, daily caps, markup, voice kill switch (on by default; off blocks
					voice calls for that org), and suspension. All amounts are in USD (stored as integer
					micro-USD).
				</CardDescription>
			</CardHeader>
			<CardContent>
				{orgs.isPending ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-12 w-full" />
						<Skeleton className="h-12 w-full" />
						<Skeleton className="h-12 w-full" />
					</div>
				) : orgs.isError ? (
					<LoadError title="Could not load organizations" query={orgs} />
				) : orgs.data.length === 0 ? (
					<p className="text-sm text-muted-foreground">No organizations yet.</p>
				) : (
					<div className="flex flex-col gap-4">
						<div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
							<div className="relative max-w-xs flex-1">
								<SearchIcon
									aria-hidden="true"
									className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
								/>
								<Input
									value={search}
									onChange={(e) => setSearch(e.target.value)}
									placeholder="Filter by name or slug…"
									aria-label="Filter organizations by name or slug"
									className="pl-8"
								/>
							</div>
							<div className="flex items-center gap-1.5" role="group" aria-label="Filter by status">
								{(['all', 'active', 'suspended'] as const).map((status) => (
									<Button
										key={status}
										type="button"
										size="sm"
										variant={statusFilter === status ? 'default' : 'outline'}
										aria-pressed={statusFilter === status}
										onClick={() => setStatusFilter(status)}
									>
										{status === 'all' ? 'All' : status === 'active' ? 'Active' : 'Suspended'}
									</Button>
								))}
							</div>
						</div>
						{filteredOrgs.length === 0 ? (
							<p className="text-sm text-muted-foreground">No organizations match this filter.</p>
						) : (
							<Table>
								<TableHeader>
									<TableRow>
										<TableHead>Organization</TableHead>
										<TableHead>Status</TableHead>
										<TableHead className="text-right">Balance (USD)</TableHead>
										<TableHead className="text-right">Daily cap (USD)</TableHead>
										<TableHead>Markup</TableHead>
										<TableHead>Voice (on by default)</TableHead>
										<TableHead className="text-right">Actions</TableHead>
									</TableRow>
								</TableHeader>
								<TableBody>
									{filteredOrgs.map((org) => (
										<TableRow key={org.id}>
											<TableCell>
												<div className="font-medium">{org.name}</div>
												<div className="text-xs text-muted-foreground">{org.slug}</div>
											</TableCell>
											<TableCell>
												<Badge variant={org.status === 'active' ? 'secondary' : 'destructive'}>
													{org.status === 'active' ? 'Active' : 'Suspended'}
												</Badge>
											</TableCell>
											<TableCell className="text-right tabular-nums">
												<AdminMoney microUsd={org.balanceMicroUsd} />
											</TableCell>
											<TableCell className="text-right tabular-nums">
												<AdminMoney microUsd={org.dailyCapMicroUsd} />
											</TableCell>
											<TableCell className="text-xs tabular-nums">
												{formatMarkup(org.markupBps)}
											</TableCell>
											<TableCell>
												<Switch
													checked={org.voiceEnabled}
													disabled={voicePending}
													aria-label={`Allow voice calls for ${org.name} (on by default; off blocks voice calls)`}
													onCheckedChange={(enabled) => onToggleVoice(org.id, enabled)}
												/>
											</TableCell>
											<TableCell className="text-right">
												<div className="flex flex-wrap justify-end gap-2">
													<Button variant="outline" size="sm" onClick={() => onOpenGrant(org)}>
														Grant
													</Button>
													<Button variant="outline" size="sm" onClick={() => onOpenCaps(org)}>
														Caps
													</Button>
													{org.status === 'active' ? (
														<ConfirmButton
															label="Suspend"
															variant="destructive"
															size="sm"
															title={`Suspend ${org.name}?`}
															description="Members of this organization cannot run agents or start new work until it is restored."
															pending={suspendPending}
															onConfirm={() => onToggleSuspend(org.id, true)}
														/>
													) : (
														<Button
															variant="outline"
															size="sm"
															disabled={suspendPending}
															onClick={() => onToggleSuspend(org.id, false)}
														>
															Unsuspend
														</Button>
													)}
												</div>
											</TableCell>
										</TableRow>
									))}
								</TableBody>
							</Table>
						)}
					</div>
				)}
			</CardContent>
		</Card>
	)
}

function AdminPage() {
	const queryClient = useQueryClient()
	const orgs = useQuery(adminOrgsQuery)
	const reconciles = useQuery(adminReconcileRunsQuery)

	const [grantTarget, setGrantTarget] = useState<{ org: AdminOrg; ref: string } | null>(null)
	const [grantAmount, setGrantAmount] = useState('10')

	const [capsTarget, setCapsTarget] = useState<AdminOrg | null>(null)
	const [capUsd, setCapUsd] = useState('')
	const [markupBps, setMarkupBps] = useState('12500')

	const invalidateAdmin = async () => {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: adminOrgsQuery.queryKey }),
			queryClient.invalidateQueries({ queryKey: ['usage'] }),
		])
	}

	const grantMutation = useMutation({
		mutationFn: (input: { orgId: string; amountUsd: string; ref: string }) =>
			grantOrgCreditsRequest(input.orgId, { amountUsd: input.amountUsd, ref: input.ref }),
		onSuccess: async (res) => {
			await invalidateAdmin()
			toast.success(
				res.posted
					? `Granted ${formatMicroUsd(res.microUsd)} USD`
					: 'Grant was already applied (idempotent)',
			)
			setGrantTarget(null)
		},
		onError: (err) => toast.error(err.message || 'Could not grant credits'),
	})

	const capsMutation = useMutation({
		mutationFn: (input: { orgId: string; dailyCapUsd: string | null; markupBps: number }) =>
			setOrgCapsRequest(input.orgId, {
				dailyCapUsd: input.dailyCapUsd,
				markupBps: input.markupBps,
			}),
		onSuccess: async () => {
			await invalidateAdmin()
			toast.success('Updated caps and markup')
			setCapsTarget(null)
		},
		onError: (err) => toast.error(err.message || 'Could not update caps'),
	})

	const suspendMutation = useMutation({
		mutationFn: (input: { orgId: string; suspended: boolean }) =>
			setOrgSuspendedRequest(input.orgId, { suspended: input.suspended }),
		onSuccess: async (res) => {
			await invalidateAdmin()
			toast.success(res.status === 'suspended' ? 'Organization suspended' : 'Organization restored')
		},
		onError: (err) => toast.error(err.message || 'Could not update organization status'),
	})

	const voiceMutation = useMutation({
		mutationFn: (input: { orgId: string; enabled: boolean }) =>
			setOrgVoiceRequest(input.orgId, { enabled: input.enabled }),
		onSuccess: async (res) => {
			await invalidateAdmin()
			toast.success(res.voiceEnabled ? 'Voice enabled' : 'Voice disabled')
		},
		onError: (err) => toast.error(err.message || 'Could not update voice setting'),
	})

	const openGrant = (org: AdminOrg) => {
		setGrantAmount('10')
		setGrantTarget({ org, ref: `grant:${crypto.randomUUID()}` })
	}

	const openCaps = (org: AdminOrg) => {
		setCapUsd(org.dailyCapMicroUsd === null ? '' : microUsdToUsd(org.dailyCapMicroUsd))
		setMarkupBps(String(org.markupBps))
		setCapsTarget(org)
	}

	const submitGrant = () => {
		if (!grantTarget) return
		grantMutation.mutate({
			orgId: grantTarget.org.id,
			amountUsd: grantAmount,
			ref: grantTarget.ref,
		})
	}

	const submitCaps = () => {
		if (!capsTarget) return
		const parsedBps = Number(markupBps)
		if (!Number.isInteger(parsedBps) || parsedBps < 0) {
			toast.error('Markup must be a non-negative integer in basis points.')
			return
		}
		capsMutation.mutate({
			orgId: capsTarget.id,
			dailyCapUsd: capUsd.trim() === '' ? null : capUsd.trim(),
			markupBps: parsedBps,
		})
	}

	return (
		<>
			<SiteHeader title="Admin" />
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<AdminOrganizationsCard
					orgs={orgs}
					voicePending={voiceMutation.isPending}
					suspendPending={suspendMutation.isPending}
					onToggleVoice={(orgId, enabled) => voiceMutation.mutate({ orgId, enabled })}
					onOpenGrant={openGrant}
					onOpenCaps={openCaps}
					onToggleSuspend={(orgId, suspended) => suspendMutation.mutate({ orgId, suspended })}
				/>
				<AdminEmailSignInCard />
				<AdminReconcileRunsCard reconciles={reconciles} />
			</div>
			<GrantCreditsDialog
				target={grantTarget}
				amount={grantAmount}
				pending={grantMutation.isPending}
				onAmountChange={setGrantAmount}
				onClose={() => setGrantTarget(null)}
				onSubmit={submitGrant}
			/>
			<CapsMarkupDialog
				target={capsTarget}
				capUsd={capUsd}
				markupBps={markupBps}
				pending={capsMutation.isPending}
				onCapUsdChange={setCapUsd}
				onMarkupBpsChange={setMarkupBps}
				onClose={() => setCapsTarget(null)}
				onSubmit={submitCaps}
			/>
		</>
	)
}
