// Platform admin: the switch for sign-in by emailed link, with what is actually in effect.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { LoadError } from '@/components/load-error'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { emailSignInSettingsQuery, setEmailSignInRequest } from '@/lib/admin'

type Settings = Awaited<ReturnType<typeof setEmailSignInRequest>>

export function emailSignInSummary(settings: Settings) {
	if (!settings.available)
		return 'Off: this server is not set up to send email, or email sign-in is disabled in its configuration.'
	if (!settings.switchOn) return 'Off: nobody can ask for a sign-in link.'
	return `On: people with an account or a pending invitation can ask for a sign-in link. A link works once, for ${settings.linkMinutes} minutes.`
}

export function AdminEmailSignInCard() {
	const queryClient = useQueryClient()
	const settings = useQuery(emailSignInSettingsQuery)
	const mutation = useMutation({
		mutationFn: setEmailSignInRequest,
		onSuccess: (next) => {
			queryClient.setQueryData(emailSignInSettingsQuery.queryKey, next)
			toast.success(next.switchOn ? 'Email sign-in turned on' : 'Email sign-in turned off')
		},
		onError: (err) => toast.error(err.message || 'Could not change email sign-in'),
	})
	return (
		<Card>
			<CardHeader>
				<CardTitle>Email sign-in</CardTitle>
				<CardDescription>
					Lets people sign in with a link sent to their email. On by default; turn it off to stop
					new links being sent.
				</CardDescription>
			</CardHeader>
			<CardContent>
				{settings.isPending ? (
					<Skeleton className="h-8 w-full" />
				) : settings.isError ? (
					<LoadError title="Could not load email sign-in" query={settings} />
				) : (
					<div className="flex items-center gap-3">
						<Switch
							checked={settings.data.switchOn}
							disabled={mutation.isPending || !settings.data.canSwitch}
							aria-label="Allow sign-in with an emailed link"
							onCheckedChange={(enabled) => mutation.mutate(enabled)}
						/>
						<p className="text-sm text-muted-foreground">{emailSignInSummary(settings.data)}</p>
					</div>
				)}
			</CardContent>
		</Card>
	)
}
