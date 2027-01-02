// shadcn block login-03: GitHub OAuth always when configured; email/password enabled in self-host mode.
import { ACCOUNT_CLOSING_MESSAGE } from '@hare/kit/browser'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { useState } from 'react'
import { EmailSignInForm } from '@/components/email-sign-in-form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldSeparator,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { authClient } from '@/lib/auth-client'
import { clearOfflineCache } from '@/lib/db/offline-cache'
import { signInWithSocial, type SocialSignInProvider } from '@/lib/social-sign-in'

export interface LoginFormProps extends React.ComponentProps<'div'> {
	error?: string
	githubConfigured?: boolean
	appleConfigured?: boolean
	emailPasswordEnabled?: boolean
	/** Whether a sign-in link can be emailed, and how many minutes one works for. */
	emailLinkEnabled?: boolean
	emailLinkMinutes?: number
}

/** Failures that a second attempt can fix; the page offers one. */
const RETRYABLE = {
	github_unavailable:
		'GitHub did not answer, so we could not check your account. This is usually temporary.',
	sign_in_check_failed: 'Hare could not check your account just now. This is usually temporary.',
} as const

/** The `?error=` values a sign-in link that no longer works comes back with. */
const EMAIL_LINK_ERRORS = new Set(['INVALID_TOKEN', 'EXPIRED_TOKEN', 'ATTEMPTS_EXCEEDED'])

/** Plain wording for the `?error=` a refused sign-in lands with. */
export function signInErrorMessage(error: string) {
	if (error in RETRYABLE) return RETRYABLE[error as keyof typeof RETRYABLE]
	if (error === 'account_closing') return ACCOUNT_CLOSING_MESSAGE
	if (error === 'github_not_allowed')
		return 'This GitHub account has not been invited to Hare yet. Sign in with a different GitHub account, or ask for an invite.'
	if (EMAIL_LINK_ERRORS.has(error))
		return 'That sign-in link has expired or was already used. Ask for a new one.'
	return 'Sign-in did not finish. Please try again.'
}

function EmailPasswordForm({
	mode,
	name,
	email,
	password,
	pending,
	onNameChange,
	onEmailChange,
	onPasswordChange,
	onToggleMode,
	onSubmit,
}: {
	mode: 'sign-in' | 'sign-up'
	name: string
	email: string
	password: string
	pending: boolean
	onNameChange: (value: string) => void
	onEmailChange: (value: string) => void
	onPasswordChange: (value: string) => void
	onToggleMode: () => void
	onSubmit: (event: React.FormEvent<HTMLFormElement>) => void
}) {
	return (
		<form onSubmit={onSubmit}>
			<FieldGroup>
				{mode === 'sign-up' ? (
					<Field>
						<FieldLabel htmlFor="name">Name</FieldLabel>
						<Input
							id="name"
							type="text"
							autoComplete="name"
							placeholder="Ada Lovelace"
							value={name}
							onChange={(e) => onNameChange(e.target.value)}
							disabled={pending}
						/>
					</Field>
				) : null}
				<Field>
					<FieldLabel htmlFor="email">Email</FieldLabel>
					<Input
						id="email"
						type="email"
						autoComplete="email"
						placeholder="you@example.com"
						required
						value={email}
						onChange={(e) => onEmailChange(e.target.value)}
						disabled={pending}
					/>
				</Field>
				<Field>
					<FieldLabel htmlFor="password">Password</FieldLabel>
					<Input
						id="password"
						type="password"
						autoComplete={mode === 'sign-up' ? 'new-password' : 'current-password'}
						required
						minLength={8}
						value={password}
						onChange={(e) => onPasswordChange(e.target.value)}
						disabled={pending}
					/>
				</Field>
				<Field>
					<Button type="submit" disabled={pending}>
						{mode === 'sign-up' ? 'Create account' : 'Sign in'}
					</Button>
					<FieldDescription className="text-center">
						{mode === 'sign-up' ? 'Already have an account?' : "Don't have an account?"}{' '}
						<button
							type="button"
							className="underline underline-offset-4 hover:text-foreground"
							onClick={onToggleMode}
						>
							{mode === 'sign-up' ? 'Sign in' : 'Create one'}
						</button>
					</FieldDescription>
				</Field>
			</FieldGroup>
		</form>
	)
}

function SocialLoginButtons({
	showGithub,
	showApple,
	pending,
	onSocialSignIn,
}: {
	showGithub: boolean
	showApple: boolean
	pending: boolean
	onSocialSignIn: (provider: SocialSignInProvider) => void
}) {
	return (
		<>
			{showGithub ? (
				<Field>
					<Button
						variant="outline"
						type="button"
						disabled={pending}
						onClick={() => onSocialSignIn('github')}
					>
						<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">
							<path
								d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
								fill="currentColor"
							/>
						</svg>
						Continue with GitHub
					</Button>
				</Field>
			) : null}
			{showApple ? (
				<Field>
					<Button
						variant="outline"
						type="button"
						disabled={pending}
						onClick={() => onSocialSignIn('apple')}
					>
						<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">
							<path
								d="M16.365 1.43c0 1.14-.42 2.2-1.26 3.02-.84.83-1.86 1.3-2.98 1.22-.02-1.12.44-2.18 1.26-3 .82-.82 1.88-1.28 2.98-1.24zM20.6 17.15c-.54 1.24-.8 1.8-1.5 2.9-.98 1.5-2.36 3.37-4.07 3.38-1.52.02-1.9-.98-3.95-.96-2.05.01-2.47.99-3.98.97-1.71-.02-3.02-1.7-4-3.2-2.74-4.2-3.03-9.13-1.34-11.75 1.2-1.86 3.1-2.95 4.88-2.95 1.82 0 2.96.99 4.46.99 1.46 0 2.35-.99 4.45-.99 1.59 0 3.27.86 4.47 2.36-3.93 2.15-3.3 7.76.58 9.25z"
								fill="currentColor"
							/>
						</svg>
						Continue with Apple
					</Button>
				</Field>
			) : null}
		</>
	)
}

export function LoginForm({
	className,
	error,
	githubConfigured = true,
	appleConfigured = false,
	emailPasswordEnabled = false,
	emailLinkEnabled = false,
	emailLinkMinutes = 10,
	...props
}: LoginFormProps) {
	const navigate = useNavigate()
	const queryClient = useQueryClient()
	const [pending, setPending] = useState(false)
	const [mode, setMode] = useState<'sign-in' | 'sign-up'>('sign-in')
	const [name, setName] = useState('')
	const [email, setEmail] = useState('')
	const [password, setPassword] = useState('')
	const [formError, setFormError] = useState<string | null>(null)

	async function startSocialSignIn(provider: SocialSignInProvider) {
		setPending(true)
		setFormError(null)
		try {
			const { error } = await signInWithSocial(provider)
			// On success the browser is already leaving for the provider.
			if (error) setFormError(error.message || 'Could not start sign-in. Try again in a moment.')
		} finally {
			setPending(false)
		}
	}

	async function submitEmailPassword(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault()
		setPending(true)
		setFormError(null)
		try {
			const result =
				mode === 'sign-up'
					? await authClient.signUp.email({
							name: name.trim() || email.trim(),
							email: email.trim(),
							password,
							callbackURL: '/',
						})
					: await authClient.signIn.email({
							email: email.trim(),
							password,
							callbackURL: '/',
						})
			if (result.error) {
				setFormError(result.error.message || 'Authentication failed.')
				return
			}
			queryClient.clear()
			await clearOfflineCache()
			await navigate({ to: '/' })
		} finally {
			setPending(false)
		}
	}

	const description = emailPasswordEnabled
		? 'Sign in to your self-hosted Hare instance.'
		: 'Hare is invite-only while billing is being built.'

	const showGithub = githubConfigured || !emailPasswordEnabled
	const showApple = appleConfigured
	const displayedError = formError ?? (error ? signInErrorMessage(error) : null)
	const canRetryGithub = !formError && showGithub && error !== undefined && error in RETRYABLE

	return (
		<div className={cn('flex flex-col gap-6', className)} {...props}>
			<Card>
				<CardHeader className="text-center">
					<CardTitle className="text-xl">Sign in to Hare</CardTitle>
					<CardDescription>{description}</CardDescription>
				</CardHeader>
				<CardContent>
					<FieldGroup>
						{emailPasswordEnabled ? (
							<EmailPasswordForm
								mode={mode}
								name={name}
								email={email}
								password={password}
								pending={pending}
								onNameChange={setName}
								onEmailChange={setEmail}
								onPasswordChange={setPassword}
								onToggleMode={() => {
									setFormError(null)
									setMode((prev) => (prev === 'sign-up' ? 'sign-in' : 'sign-up'))
								}}
								onSubmit={submitEmailPassword}
							/>
						) : null}
						{emailPasswordEnabled && (showGithub || showApple) ? (
							<FieldSeparator>Or continue with</FieldSeparator>
						) : null}
						<SocialLoginButtons
							showGithub={showGithub}
							showApple={showApple}
							pending={pending}
							onSocialSignIn={startSocialSignIn}
						/>
						{emailLinkEnabled ? (
							<EmailSignInForm
								callbackURL="/"
								errorCallbackURL="/sign-in"
								linkMinutes={emailLinkMinutes}
								disabled={pending}
							/>
						) : null}
						{displayedError ? (
							<FieldDescription role="alert" className="text-center text-destructive">
								{displayedError}{' '}
								{canRetryGithub ? (
									<button
										type="button"
										className="underline underline-offset-4"
										disabled={pending}
										onClick={() => startSocialSignIn('github')}
									>
										Try again
									</button>
								) : null}
							</FieldDescription>
						) : null}
					</FieldGroup>
				</CardContent>
			</Card>
		</div>
	)
}
