import { isMcpScope, MCP_SCOPE_CATALOG } from '@hare/core/schemas'
import { useQuery } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { ShieldAlertIcon, ShieldCheckIcon } from 'lucide-react'
import { useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
	Card,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { apiClient, unwrap } from '@/lib/api-client'
import { authClient } from '@/lib/auth-client'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/oauth/consent')({
	validateSearch: (search: Record<string, unknown>) => ({
		client_id: typeof search.client_id === 'string' ? search.client_id : undefined,
		scope: typeof search.scope === 'string' ? search.scope : undefined,
	}),
	beforeLoad: async ({ location }) => {
		const session = await getSession()
		if (!session) {
			throw redirect({
				to: '/sign-in',
				search: { ...(location.search as Record<string, unknown>), error: undefined },
			})
		}
		return { session }
	},
	component: ConsentPage,
})

function ConsentOrgSection({
	needsOrgSelection,
	orgs,
	activeOrgId,
	activeOrg,
	onSelectOrg,
}: {
	needsOrgSelection: boolean
	orgs: Array<{ id: string; name: string }>
	activeOrgId: string | undefined
	activeOrg: { id: string; name: string } | undefined
	onSelectOrg: (id: string) => void
}) {
	if (needsOrgSelection) {
		return (
			<div className="space-y-1.5">
				<Label htmlFor="consent-org">Organization</Label>
				<Select value={activeOrgId} onValueChange={onSelectOrg}>
					<SelectTrigger id="consent-org" className="w-full">
						<SelectValue placeholder="Select an organization" />
					</SelectTrigger>
					<SelectContent>
						{orgs.map((org) => (
							<SelectItem key={org.id} value={org.id}>
								{org.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		)
	}
	if (!activeOrg) return null
	return (
		<div className="rounded-md border bg-muted/50 px-3 py-2 text-sm">
			<span className="text-muted-foreground">Organization: </span>
			<span className="font-medium">{activeOrg.name}</span>
		</div>
	)
}

function ConsentScopeList({ requestedScopes }: { requestedScopes: readonly string[] }) {
	return (
		<div className="space-y-2.5">
			<p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
				Requested permissions
			</p>
			{requestedScopes.length === 0 ? (
				<p className="text-sm text-muted-foreground">Basic account access</p>
			) : (
				<ul className="space-y-2">
					{requestedScopes.map((scope) => {
						const info = isMcpScope(scope) ? MCP_SCOPE_CATALOG[scope] : null
						return (
							<li key={scope} className="rounded-md border p-3 text-sm">
								<div className="font-medium">{info ? info.label : scope}</div>
								{info ? (
									<p className="mt-0.5 text-xs text-muted-foreground">{info.description}</p>
								) : null}
							</li>
						)
					})}
				</ul>
			)}
		</div>
	)
}

async function submitOAuthConsent(options: {
	accept: boolean
	requestsMcpScope: boolean
	activeOrgId: string | undefined
	currentOrgId: string | null | undefined
	requestedScopes: readonly string[]
}): Promise<string | null> {
	const { accept, requestsMcpScope, activeOrgId, currentOrgId, requestedScopes } = options
	if (accept && requestsMcpScope && activeOrgId && activeOrgId !== currentOrgId) {
		const setRes = await authClient.organization.setActive({ organizationId: activeOrgId })
		if (setRes.error) return setRes.error.message ?? 'Could not select organization.'
	}
	const res = await authClient.oauth2.consent({
		accept,
		...(accept && requestedScopes.length > 0 ? { scope: requestedScopes.join(' ') } : {}),
	})
	if (res.error) return res.error.message ?? 'Could not complete authorization.'
	const data = res.data as { url?: string; redirect_uri?: string } | null
	const target = data?.url ?? data?.redirect_uri
	if (target) window.location.href = target
	return null
}

function useConsentContext(
	search: { client_id?: string; scope?: string },
	sessionOrgId: string | null | undefined,
	selectedOrgId: string | undefined,
) {
	const requestedScopes = (search.scope ?? '')
		.split(/\s+/)
		.map((s) => s.trim())
		.filter(Boolean)

	const meQuery = useQuery({
		queryKey: ['me'],
		queryFn: async () => unwrap(await (await apiClient()).v1.me.get()),
	})

	const clientQuery = useQuery({
		queryKey: ['oauth-public-client', search.client_id],
		enabled: Boolean(search.client_id),
		queryFn: async () => {
			if (!search.client_id) return null
			const res = await authClient.oauth2.publicClient({
				query: { client_id: search.client_id },
			})
			return res.data ?? null
		},
	})

	const orgs = meQuery.data?.orgs ?? []
	const initialOrgId = sessionOrgId ?? meQuery.data?.activeOrganizationId
	const activeOrgId = selectedOrgId ?? initialOrgId ?? orgs[0]?.id ?? undefined
	const activeOrg = orgs.find((o) => o.id === activeOrgId)
	const needsOrgSelection = !initialOrgId && orgs.length > 0
	const requestsMcpScope = requestedScopes.some((s) => s.startsWith('hare:'))
	const adminBlocked = requestedScopes.includes('hare:admin') && !meQuery.data?.isPlatformAdmin
	const orgMissing = requestsMcpScope && !activeOrgId
	const clientName =
		(clientQuery.data as { client_name?: string } | null)?.client_name ??
		search.client_id ??
		'An application'

	return {
		requestedScopes,
		orgs,
		activeOrgId,
		activeOrg,
		needsOrgSelection,
		requestsMcpScope,
		adminBlocked,
		orgMissing,
		clientName,
	}
}

function ConsentPage() {
	const search = Route.useSearch()
	const { session } = Route.useRouteContext()
	const [submitting, setSubmitting] = useState(false)
	const [error, setError] = useState<string | null>(null)
	const [selectedOrgId, setSelectedOrgId] = useState<string | undefined>(undefined)

	const {
		requestedScopes,
		orgs,
		activeOrgId,
		activeOrg,
		needsOrgSelection,
		requestsMcpScope,
		adminBlocked,
		orgMissing,
		clientName,
	} = useConsentContext(search, session.session.activeOrganizationId, selectedOrgId)

	async function decide(accept: boolean) {
		setError(null)
		setSubmitting(true)
		try {
			const err = await submitOAuthConsent({
				accept,
				requestsMcpScope,
				activeOrgId,
				currentOrgId: session.session.activeOrganizationId,
				requestedScopes,
			})
			if (err) setError(err)
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Could not complete authorization.')
		} finally {
			setSubmitting(false)
		}
	}

	return (
		<div className="flex min-h-svh flex-col items-center justify-center bg-muted p-6 md:p-10">
			<Card className="w-full max-w-md">
				<CardHeader>
					<CardTitle className="flex items-center gap-2 text-lg">
						<ShieldCheckIcon className="size-5 shrink-0 text-primary" />
						<span className="min-w-0 break-words">Authorize {clientName}</span>
					</CardTitle>
					<CardDescription>
						{activeOrg
							? `This will grant access restricted to the "${activeOrg.name}" organization.`
							: 'Review the permissions requested by this application.'}
					</CardDescription>
				</CardHeader>
				<CardContent className="space-y-4">
					<ConsentOrgSection
						needsOrgSelection={needsOrgSelection}
						orgs={orgs}
						activeOrgId={activeOrgId}
						activeOrg={activeOrg}
						onSelectOrg={setSelectedOrgId}
					/>
					<ConsentScopeList requestedScopes={requestedScopes} />
					{adminBlocked ? (
						<Alert variant="destructive">
							<ShieldAlertIcon className="size-4" />
							<AlertTitle>Platform admin scope unavailable</AlertTitle>
							<AlertDescription>
								This application requested platform administration access, which can only be granted
								to platform admins.
							</AlertDescription>
						</Alert>
					) : null}
					{error ? (
						<Alert variant="destructive">
							<AlertDescription>{error}</AlertDescription>
						</Alert>
					) : null}
				</CardContent>
				<CardFooter className="flex justify-end gap-2">
					<Button variant="outline" disabled={submitting} onClick={() => decide(false)}>
						Deny
					</Button>
					<Button disabled={submitting || adminBlocked || orgMissing} onClick={() => decide(true)}>
						Allow
					</Button>
				</CardFooter>
			</Card>
		</div>
	)
}
