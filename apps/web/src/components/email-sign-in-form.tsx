// "Continue with email": asks for an address and emails it a sign-in link (src/lib/email-sign-in.ts).
import { MailIcon } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { authClient } from '@/lib/auth-client'

export interface EmailSignInFormProps {
	/** Where the link lands after signing in. */
	callbackURL: string
	/** Where a link that no longer works lands; `?error=` is added to it. */
	errorCallbackURL: string
	/** How many minutes a link works for. */
	linkMinutes: number
	disabled?: boolean
	client?: Pick<typeof authClient, 'signIn'>
}

export function EmailSignInForm({
	callbackURL,
	errorCallbackURL,
	linkMinutes,
	disabled = false,
	client = authClient,
}: EmailSignInFormProps) {
	const [open, setOpen] = useState(false)
	const [email, setEmail] = useState('')
	const [pending, setPending] = useState(false)
	const [sentTo, setSentTo] = useState<string | null>(null)
	const [error, setError] = useState<string | null>(null)

	async function submit(event: React.FormEvent<HTMLFormElement>) {
		event.preventDefault()
		const address = email.trim().toLowerCase()
		setPending(true)
		setError(null)
		try {
			const result = await client.signIn.magicLink({
				email: address,
				// Only used the first time someone signs in.
				name: address.split('@')[0],
				callbackURL,
				errorCallbackURL,
			})
			if (result.error) setError(result.error.message || 'Could not send the link. Try again.')
			else setSentTo(address)
		} catch {
			setError('Could not send the link. Check your connection and try again.')
		} finally {
			setPending(false)
		}
	}

	if (sentTo) {
		return (
			<Field>
				<FieldDescription className="text-center" role="status">
					Check your email. If {sentTo} has an account or an invitation, a sign-in link is on its
					way. It works once and stops working after {linkMinutes} minutes.
				</FieldDescription>
				<Button variant="ghost" type="button" onClick={() => setSentTo(null)}>
					Use a different email
				</Button>
			</Field>
		)
	}

	if (!open) {
		return (
			<Field>
				<Button variant="outline" type="button" disabled={disabled} onClick={() => setOpen(true)}>
					<MailIcon />
					Continue with email
				</Button>
			</Field>
		)
	}

	return (
		<form onSubmit={submit}>
			<Field>
				<FieldLabel htmlFor="sign-in-email">Email</FieldLabel>
				<Input
					id="sign-in-email"
					type="email"
					autoComplete="email"
					placeholder="you@example.com"
					required
					autoFocus
					value={email}
					onChange={(event) => setEmail(event.target.value)}
					disabled={pending}
				/>
				<Button type="submit" disabled={pending || disabled}>
					Email me a sign-in link
				</Button>
				{error ? (
					<FieldDescription className="text-center text-destructive" role="alert">
						{error}
					</FieldDescription>
				) : null}
			</Field>
		</form>
	)
}
