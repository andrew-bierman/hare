import { createFileRoute, Link } from '@tanstack/react-router'
import { ByokKeysCard } from '@/components/byok-keys'
import { SiteHeader } from '@/components/site-header'

export const Route = createFileRoute('/_app/provider-keys')({ component: ProviderKeysPage })

function ProviderKeysPage() {
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''

	return (
		<>
			<SiteHeader title="Provider keys" />
			<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
				<p className="text-sm text-muted-foreground">
					Models on your own keys are billed by your provider, not Hare.{' '}
					<Link to="/usage" className="underline underline-offset-4 hover:text-foreground">
						View usage
					</Link>
				</p>
				{orgId ? <ByokKeysCard orgId={orgId} /> : null}
			</div>
		</>
	)
}
