import { useQueryClient } from '@tanstack/react-query'
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { EmailSignInForm } from '@/components/email-sign-in-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup } from '@/components/ui/field'
import { authClient } from '@/lib/auth-client'
import { getSignInConfig } from '@/lib/auth-config'
import {
	acceptInviteRequest,
	clearInviteCookieRequest,
	fetchInviteInfoRequest,
	setInviteCookieRequest,
} from '@/lib/member-queries'
import { getSession } from '@/lib/session'

export const Route = createFileRoute('/invite/$invitationId')({
	validateSearch: (search: Record<string, unknown>) => ({
		error: typeof search.error === 'string' ? search.error : undefined,
	}),
	loader: async ({ params }) => {
		const [invite, session, signInConfig] = await Promise.all([
			fetchInviteInfoRequest(params.invitationId),
			getSession(),
			getSignInConfig(),
		])
		return { invite, session, signInConfig }
	},
	component: AcceptInvitePage,
})

function inviteInvalidReason(
	invite: Awaited<ReturnType<typeof fetchInviteInfoRequest>>,
): string | undefined {
	if (!invite) return 'This invite link was not found.'
	if (invite.status === 'canceled') return 'This invite link has been revoked.'
	if (invite.status !== 'pending') return 'This invite link has already been used.'
	if (invite.expired) return 'This invite link has expired.'
	return undefined
}

function InviteActionButton({
	invalidReason,
	signedIn,
	pending,
	onAccept,
	onSignIn,
}: {
	invalidReason: string | undefined
	signedIn: boolean
	pending: boolean
	onAccept: () => void
	onSignIn: () => void
}) {
	if (invalidReason) {
		return (
			<Button variant="outline" asChild>
				<Link to="/">Go to Hare</Link>
			</Button>
		)
	}
	if (signedIn) {
		return (
			<Button type="button" disabled={pending} onClick={onAccept}>
				Accept invite
			</Button>
		)
	}
	return (
		<Button variant="outline" type="button" disabled={pending} onClick={onSignIn}>
			<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">
				<path
					d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
					fill="currentColor"
				/>
			</svg>
			Continue with GitHub
		</Button>
	)
}

function AcceptInvitePage() {
	const { invitationId } = Route.useParams()
	const { error } = Route.useSearch()
	const { invite, session, signInConfig } = Route.useLoaderData()
	const navigate = useNavigate()
	const queryClient = useQueryClient()
	const [pending, setPending] = useState(false)
	const [acceptError, setAcceptError] = useState<string>()

	async function signInWithGithub() {
		setPending(true)
		setAcceptError(undefined)
		try {
			await setInviteCookieRequest(invitationId)
			const { error } = await authClient.signIn.social({
				provider: 'github',
				callbackURL: `/invite/${invitationId}`,
				errorCallbackURL: `/invite/${invitationId}?error=signin`,
			})
			if (error) throw new Error(error.message || 'Could not start sign-in.')
		} catch (err) {
			setAcceptError(err instanceof Error ? err.message : 'Could not start sign-in.')
		} finally {
			setPending(false)
		}
	}

	async function onAccept() {
		setPending(true)
		setAcceptError(undefined)
		try {
			const joined = await acceptInviteRequest(invitationId)
			await authClient.organization.setActive({ organizationId: joined.organizationId })
			await clearInviteCookieRequest()
			await queryClient.invalidateQueries()
			toast.success(`Joined ${invite?.organizationName ?? 'organization'}`)
			await navigate({ to: '/' })
		} catch (err) {
			setAcceptError(err instanceof Error ? err.message : 'Could not accept invitation.')
		} finally {
			setPending(false)
		}
	}

	const invalidReason = inviteInvalidReason(invite)

	return (
		<div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted p-6 md:p-10">
			<div className="flex w-full max-w-sm flex-col gap-6">
				<Card>
					<CardHeader className="text-center">
						<CardTitle className="text-xl">
							{invalidReason
								? 'Invalid invite'
								: `Join ${invite?.organizationName ?? 'organization'}`}
						</CardTitle>
						<CardDescription>
							{invalidReason ?? `You have been invited to join as a ${invite?.role ?? 'member'}.`}
						</CardDescription>
					</CardHeader>
					<CardContent>
						<FieldGroup>
							<Field>
								<InviteActionButton
									invalidReason={invalidReason}
									signedIn={Boolean(session)}
									pending={pending}
									onAccept={onAccept}
									onSignIn={signInWithGithub}
								/>
								{error ? (
									<FieldDescription className="text-center text-destructive">
										Sign-in failed. An emailed sign-in link works once and for a short time, so ask
										for a new one.
									</FieldDescription>
								) : null}
								{acceptError ? (
									<FieldDescription className="text-center text-destructive">
										{acceptError}
									</FieldDescription>
								) : null}
							</Field>
							{!invalidReason && !session && signInConfig.emailLinkEnabled ? (
								<EmailSignInForm
									callbackURL={`/invite/${invitationId}`}
									errorCallbackURL={`/invite/${invitationId}`}
									linkMinutes={signInConfig.emailLinkMinutes}
									disabled={pending}
								/>
							) : null}
						</FieldGroup>
					</CardContent>
				</Card>
			</div>
		</div>
	)
}
