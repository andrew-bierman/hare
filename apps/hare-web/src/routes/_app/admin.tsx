import { formatMicroUsd, microUsdToUsd } from '@hare/kit/browser'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { LocalDateTime } from '@/components/local-time'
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
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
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

	return (
		<>
			<SiteHeader title="Admin" />
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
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
								{[0, 1, 2].map((i) => (
									<Skeleton key={i} className="h-12 w-full" />
								))}
							</div>
						) : orgs.isError ? (
							<Empty>
								<EmptyHeader>
									<EmptyTitle>Could not load organizations</EmptyTitle>
									<EmptyDescription>{orgs.error.message}</EmptyDescription>
								</EmptyHeader>
							</Empty>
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
													disabled={voiceMutation.isPending}
													aria-label={`Allow voice calls for ${org.name} (on by default; off blocks voice calls)`}
													onCheckedChange={(enabled) =>
														voiceMutation.mutate({ orgId: org.id, enabled })
													}
												/>
											</TableCell>
											<TableCell className="text-right">
												<div className="flex flex-wrap justify-end gap-2">
													<Button variant="outline" size="sm" onClick={() => openGrant(org)}>
														Grant
													</Button>
													<Button variant="outline" size="sm" onClick={() => openCaps(org)}>
														Caps
													</Button>
													<Button
														variant={org.status === 'active' ? 'destructive' : 'outline'}
														size="sm"
														disabled={suspendMutation.isPending}
														onClick={() =>
															suspendMutation.mutate({
																orgId: org.id,
																suspended: org.status === 'active',
															})
														}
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
								{[0, 1, 2].map((i) => (
									<Skeleton key={i} className="h-10 w-full" />
								))}
							</div>
						) : reconciles.isError ? (
							<Empty>
								<EmptyHeader>
									<EmptyTitle>Could not load reconcile runs</EmptyTitle>
									<EmptyDescription>{reconciles.error.message}</EmptyDescription>
								</EmptyHeader>
							</Empty>
						) : reconciles.data.length === 0 ? (
							<p className="text-sm text-muted-foreground">No reconcile runs recorded yet.</p>
						) : (
							<>
								{reconciles.data.some((run) => run.gatewayChecked) ? null : (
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
											{reconciles.data.some((run) => run.gatewayChecked) ? (
												<TableHead className="text-right">Gateway (USD)</TableHead>
											) : null}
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
												{reconciles.data.some((r) => r.gatewayChecked) ? (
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
			</div>

			<Dialog
				open={grantTarget !== null}
				onOpenChange={(open) => {
					if (!open) setGrantTarget(null)
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Grant credits</DialogTitle>
						<DialogDescription>
							Add prepaid credits to {grantTarget?.org.name}. Writes an append-only grant entry.
						</DialogDescription>
					</DialogHeader>
					<form
						className="flex flex-col gap-4"
						onSubmit={(e) => {
							e.preventDefault()
							if (!grantTarget) return
							grantMutation.mutate({
								orgId: grantTarget.org.id,
								amountUsd: grantAmount,
								ref: grantTarget.ref,
							})
						}}
					>
						<Field>
							<FieldLabel htmlFor="grant-amount">Amount (USD)</FieldLabel>
							<Input
								id="grant-amount"
								inputMode="decimal"
								value={grantAmount}
								onChange={(e) => setGrantAmount(e.target.value)}
								placeholder="10.00"
								required
							/>
							<FieldDescription>Up to 6 decimal places. Idempotency ref is fixed.</FieldDescription>
						</Field>
						<DialogFooter>
							<Button type="button" variant="outline" onClick={() => setGrantTarget(null)}>
								Cancel
							</Button>
							<Button type="submit" disabled={grantMutation.isPending}>
								Grant credits
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>

			<Dialog
				open={capsTarget !== null}
				onOpenChange={(open) => {
					if (!open) setCapsTarget(null)
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Caps &amp; markup</DialogTitle>
						<DialogDescription>
							Configure daily spend limit and markup for {capsTarget?.name}.
						</DialogDescription>
					</DialogHeader>
					<form
						className="flex flex-col gap-4"
						onSubmit={(e) => {
							e.preventDefault()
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
						}}
					>
						<Field>
							<FieldLabel htmlFor="daily-cap-usd">Daily cap (USD)</FieldLabel>
							<Input
								id="daily-cap-usd"
								inputMode="decimal"
								value={capUsd}
								onChange={(e) => setCapUsd(e.target.value)}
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
								onChange={(e) => setMarkupBps(e.target.value)}
								required
							/>
							<FieldDescription>10000 = 1.00× (cost), 12500 = 1.25×.</FieldDescription>
						</Field>
						<DialogFooter>
							<Button type="button" variant="outline" onClick={() => setCapsTarget(null)}>
								Cancel
							</Button>
							<Button type="submit" disabled={capsMutation.isPending}>
								Save
							</Button>
						</DialogFooter>
					</form>
				</DialogContent>
			</Dialog>
		</>
	)
}
