import { formatMicroUsd, microUsdToUsd } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { LocalDateTime } from '@/components/local-time'
import { LoadError } from '@/components/load-error'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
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

export const Route = createFileRoute('/_app/admin')({
	beforeLoad: ({ context }) => {
		if (!context.isPlatformAdmin) throw redirect({ to: '/' })
	},
	component: AdminPage,
})

interface AdminOrg {
	id: string
	name: string
	slug: string
	createdAt: number
	balanceMicroUsd: number
	dailyCapMicroUsd: number | null
	markupBps: number
	voiceEnabled: boolean
	status: 'active' | 'suspended'
}

function Money({ microUsd }: { microUsd: number | null }) {
	if (microUsd === null) return <span className="text-muted-foreground">No cap</span>
	return (
		<span title={`${microUsdToUsd(microUsd)} USD (${microUsd.toLocaleString('en-US')} µ$)`}>
			{formatMicroUsd(microUsd)} USD
		</span>
	)
}

function formatMarkup(bps: number) {
	return `${(bps / 10_000).toFixed(2)}× (${bps} bps)`
}

function AdminOrganizationsCard({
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
							{orgs.data.map((org) => (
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
										<Money microUsd={org.balanceMicroUsd} />
									</TableCell>
									<TableCell className="text-right tabular-nums">
										<Money microUsd={org.dailyCapMicroUsd} />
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
											<Button
												variant={org.status === 'active' ? 'destructive' : 'outline'}
												size="sm"
												disabled={suspendPending}
												onClick={() => onToggleSuspend(org.id, org.status === 'active')}
											>
												{org.status === 'active' ? 'Suspend' : 'Unsuspend'}
											</Button>
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				)}
			</CardContent>
		</Card>
	)
}

function AdminReconcileRunsCard({
	reconciles,
}: {
	reconciles: ReturnType<
		typeof useQuery<Awaited<ReturnType<NonNullable<typeof adminReconcileRunsQuery.queryFn>>>>
	>
}) {
	const hasGateway = reconciles.data?.some((run) => run.gatewayChecked) ?? false
	return (
		<Card>
			<CardHeader>
				<CardTitle>Recent reconcile runs</CardTitle>
				<CardDescription>
					Hourly balance invariant and AI Gateway cost checks (all amounts in USD).
				</CardDescription>
			</CardHeader>
			<CardContent>
				{reconciles.isPending ? (
					<div className="flex flex-col gap-2">
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
						<Skeleton className="h-10 w-full" />
					</div>
				) : reconciles.isError ? (
					<LoadError title="Could not load reconcile runs" query={reconciles} />
				) : reconciles.data.length === 0 ? (
					<p className="text-sm text-muted-foreground">No reconcile runs recorded yet.</p>
				) : (
					<>
						{hasGateway ? null : (
							<p className="mb-3 text-xs text-muted-foreground">
								AI Gateway cost checks are skipped until{' '}
								<code className="font-mono">AI_GATEWAY_ID</code>,{' '}
								<code className="font-mono">CF_ACCOUNT_ID</code>, and{' '}
								<code className="font-mono">CF_ANALYTICS_TOKEN</code> are set on{' '}
								<code className="font-mono">hare-agents</code>.
							</p>
						)}
						<Table>
							<TableHeader>
								<TableRow>
									<TableHead>Recorded</TableHead>
									<TableHead>Organization</TableHead>
									<TableHead>Window</TableHead>
									<TableHead className="text-right">Ledger base (USD)</TableHead>
									{hasGateway ? <TableHead className="text-right">Gateway (USD)</TableHead> : null}
									<TableHead className="text-right">Balance drift (USD)</TableHead>
									<TableHead>Status</TableHead>
								</TableRow>
							</TableHeader>
							<TableBody>
								{reconciles.data.map((run) => (
									<TableRow key={run.id}>
										<TableCell>
											<LocalDateTime value={run.at} />
										</TableCell>
										<TableCell>{run.organizationName}</TableCell>
										<TableCell className="text-xs text-muted-foreground">
											{new Date(run.windowStart).toISOString().slice(0, 16)}Z →{' '}
											{new Date(run.windowEnd).toISOString().slice(0, 16)}Z
										</TableCell>
										<TableCell className="text-right tabular-nums">
											<Money microUsd={run.ledgerBaseMicroUsd} />
										</TableCell>
										{hasGateway ? (
											<TableCell className="text-right tabular-nums">
												{run.gatewayChecked ? (
													<Money microUsd={run.gatewayMicroUsd} />
												) : (
													<span className="text-muted-foreground">Unchecked</span>
												)}
											</TableCell>
										) : null}
										<TableCell className="text-right tabular-nums">
											<Money microUsd={run.balanceDriftMicroUsd} />
										</TableCell>
										<TableCell>
											<Badge variant={run.status === 'ok' ? 'secondary' : 'destructive'}>
												{run.status}
											</Badge>
										</TableCell>
									</TableRow>
								))}
							</TableBody>
						</Table>
					</>
				)}
			</CardContent>
		</Card>
	)
}

function GrantCreditsDialog({
	target,
	amount,
	pending,
	onAmountChange,
	onClose,
	onSubmit,
}: {
	target: { org: AdminOrg; ref: string } | null
	amount: string
	pending: boolean
	onAmountChange: (value: string) => void
	onClose: () => void
	onSubmit: () => void
}) {
	return (
		<Dialog open={target !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Grant credits</DialogTitle>
					<DialogDescription>
						Add prepaid credits to {target?.org.name}. Writes an append-only grant entry.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault()
						onSubmit()
					}}
				>
					<Field>
						<FieldLabel htmlFor="grant-amount">Amount (USD)</FieldLabel>
						<Input
							id="grant-amount"
							inputMode="decimal"
							value={amount}
							onChange={(e) => onAmountChange(e.target.value)}
							placeholder="10.00"
							required
						/>
						<FieldDescription>Up to 6 decimal places. Idempotency ref is fixed.</FieldDescription>
					</Field>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending}>
							Grant credits
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	)
}

function CapsMarkupDialog({
	target,
	capUsd,
	markupBps,
	pending,
	onCapUsdChange,
	onMarkupBpsChange,
	onClose,
	onSubmit,
}: {
	target: AdminOrg | null
	capUsd: string
	markupBps: string
	pending: boolean
	onCapUsdChange: (value: string) => void
	onMarkupBpsChange: (value: string) => void
	onClose: () => void
	onSubmit: () => void
}) {
	return (
		<Dialog open={target !== null} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Caps &amp; markup</DialogTitle>
					<DialogDescription>
						Configure daily spend limit and markup for {target?.name}.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-4"
					onSubmit={(e) => {
						e.preventDefault()
						onSubmit()
					}}
				>
					<Field>
						<FieldLabel htmlFor="daily-cap-usd">Daily cap (USD)</FieldLabel>
						<Input
							id="daily-cap-usd"
							inputMode="decimal"
							value={capUsd}
							onChange={(e) => onCapUsdChange(e.target.value)}
							placeholder="Leave empty for no cap"
						/>
						<FieldDescription>
							Org-wide daily spend cap in USD. Resets at midnight in the organization&apos;s
							timezone.
						</FieldDescription>
					</Field>
					<Field>
						<FieldLabel htmlFor="markup-bps">Markup (basis points)</FieldLabel>
						<Input
							id="markup-bps"
							inputMode="numeric"
							value={markupBps}
							onChange={(e) => onMarkupBpsChange(e.target.value)}
							required
						/>
						<FieldDescription>10000 = 1.00× (cost), 12500 = 1.25×.</FieldDescription>
					</Field>
					<DialogFooter>
						<Button type="button" variant="outline" onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={pending}>
							Save
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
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
