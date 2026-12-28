// Linked sign-in methods: list what the user can sign in with, link configured providers, and
// unlink anything except the last remaining way in.
import { AppleIcon, Link2Icon, MailIcon, Trash2Icon, UnlinkIcon } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { LocalDateTime } from '@/components/local-time'
import { LoadError } from '@/components/load-error'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { authClient } from '@/lib/auth-client'

type LinkedAccount = {
	id: string
	providerId: string
	accountId: string
	createdAt: string | Date
	updatedAt: string | Date
}

type LinkableProvider = 'github' | 'apple'

const providerLabel = (providerId: string) =>
	providerId === 'github'
		? 'GitHub'
		: providerId === 'apple'
			? 'Apple'
			: providerId === 'credential'
				? 'Email and password'
				: providerId.charAt(0).toUpperCase() + providerId.slice(1)

function GitHubMark({ className }: { className?: string }) {
	return (
		<svg
			xmlns="http://www.w3.org/2000/svg"
			viewBox="0 0 24 24"
			aria-hidden="true"
			className={className}
			fill="currentColor"
		>
			<path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
		</svg>
	)
}

function ProviderIcon({ providerId }: { providerId: string }) {
	if (providerId === 'github') return <GitHubMark className="size-4" />
	if (providerId === 'apple') return <AppleIcon className="size-4" />
	if (providerId === 'credential') return <MailIcon className="size-4" />
	return <Link2Icon className="size-4" />
}

/** Last-account refusal message, shared by the disabled state and the click guard. */
export const LAST_SIGN_IN_METHOD_MESSAGE =
	'You cannot remove your last sign-in method. Link another sign-in method first.'

export async function fetchLinkedAccounts<TAccount>(options: {
	listAccounts: () => Promise<{ data?: TAccount[] | null; error?: { message?: string } | null }>
	isCurrent: () => boolean
}): Promise<{ ok: true; accounts: TAccount[] } | { ok: false; message: string } | null> {
	try {
		const result = await options.listAccounts()
		if (!options.isCurrent()) return null
		if (result.error) {
			return { ok: false, message: result.error.message || 'Could not load linked accounts.' }
		}
		return { ok: true, accounts: Array.isArray(result.data) ? result.data : [] }
	} catch (error) {
		if (!options.isCurrent()) return null
		return {
			ok: false,
			message: error instanceof Error ? error.message : 'Could not load linked accounts.',
		}
	}
}

export function LinkedAccounts({
	githubConfigured = false,
	appleConfigured = false,
}: {
	githubConfigured?: boolean
	appleConfigured?: boolean
}) {
	const [accounts, setAccounts] = useState<LinkedAccount[] | null>(null)
	const [loadError, setLoadError] = useState<string | null>(null)
	const [loading, setLoading] = useState(true)
	const [actionError, setActionError] = useState<string | null>(null)
	const [linking, setLinking] = useState<LinkableProvider | null>(null)
	const [unlinking, setUnlinking] = useState<string | null>(null)
	const mountedRef = useRef(true)
	const loadIdRef = useRef(0)

	useEffect(() => {
		mountedRef.current = true
		return () => {
			mountedRef.current = false
			loadIdRef.current += 1
		}
	}, [])

	const loadAccounts = useCallback(async () => {
		const loadId = ++loadIdRef.current
		const isCurrent = () => mountedRef.current && loadIdRef.current === loadId
		setLoading(true)
		try {
			const outcome = await fetchLinkedAccounts({
				listAccounts: () => authClient.listAccounts(),
				isCurrent,
			})
			if (!outcome || !isCurrent()) return
			if (outcome.ok) {
				setLoadError(null)
				setAccounts(outcome.accounts)
			} else {
				setLoadError(outcome.message)
			}
		} finally {
			if (isCurrent()) setLoading(false)
		}
	}, [])

	useEffect(() => {
		void loadAccounts()
	}, [loadAccounts])

	const providers: { id: LinkableProvider; label: string }[] = [
		...(githubConfigured ? [{ id: 'github' as const, label: 'GitHub' }] : []),
		...(appleConfigured ? [{ id: 'apple' as const, label: 'Apple' }] : []),
	]
	const linkedProviders = new Set((accounts ?? []).map((account) => account.providerId))
	const linkable = providers.filter((provider) => !linkedProviders.has(provider.id))
	// A user with one account cannot remove it: Better Auth refuses the last sign-in method, and the
	// UI disables the button and shows why rather than leaving a dead action.
	const isLastMethod = accounts?.length === 1

	async function link(provider: LinkableProvider) {
		setActionError(null)
		setLinking(provider)
		try {
			const result = await authClient.linkSocial({
				provider,
				callbackURL: '/account',
				errorCallbackURL: '/account',
			})
			if (result.error) {
				setActionError(result.error.message || `Could not link ${providerLabel(provider)}.`)
				return
			}
			// A successful link returns a provider URL and the client redirects; refresh otherwise.
			await loadAccounts()
		} catch (error) {
			setActionError(
				error instanceof Error ? error.message : `Could not link ${providerLabel(provider)}.`,
			)
		} finally {
			setLinking(null)
		}
	}

	async function unlink(account: LinkedAccount) {
		setActionError(null)
		if (accounts && accounts.length <= 1) {
			setActionError(LAST_SIGN_IN_METHOD_MESSAGE)
			return
		}
		setUnlinking(account.id)
		try {
			const result = await authClient.unlinkAccount({ accountId: account.id })
			if (result.error) {
				setActionError(result.error.message || 'Could not unlink that sign-in method.')
				return
			}
			await loadAccounts()
		} catch (error) {
			setActionError(
				error instanceof Error ? error.message : 'Could not unlink that sign-in method.',
			)
		} finally {
			setUnlinking(null)
		}
	}

	return (
		<section className="space-y-4" aria-labelledby="linked-accounts-heading">
			<div className="space-y-1">
				<h3 id="linked-accounts-heading" className="text-base font-medium">
					Linked accounts
				</h3>
				<p className="text-sm text-muted-foreground">
					Sign-in methods connected to your account. Keep at least one so you can get back in.
				</p>
			</div>

			{loadError ? (
				<LoadError
					title="Could not load linked accounts"
					query={{ error: new Error(loadError), isFetching: loading, refetch: loadAccounts }}
				/>
			) : accounts === null ? (
				<div className="space-y-3">
					<Skeleton className="h-16 w-full" />
					<Skeleton className="h-16 w-full" />
				</div>
			) : accounts.length === 0 ? (
				<p className="text-sm text-muted-foreground">No sign-in methods linked yet.</p>
			) : (
				<ItemGroup>
					{accounts.map((account) => {
						const lastMethod = accounts.length === 1
						return (
							<Item key={account.id} variant="outline">
								<ItemMedia variant="icon">
									<ProviderIcon providerId={account.providerId} />
								</ItemMedia>
								<ItemContent>
									<ItemTitle>{providerLabel(account.providerId)}</ItemTitle>
									<ItemDescription>
										Linked <LocalDateTime value={account.createdAt} />
									</ItemDescription>
								</ItemContent>
								<ItemActions>
									<Button
										variant="outline"
										size="sm"
										aria-label={`Unlink ${providerLabel(account.providerId)}`}
										disabled={lastMethod || unlinking !== null}
										onClick={() => void unlink(account)}
									>
										<UnlinkIcon className="mr-1.5 size-3.5" />
										Unlink
									</Button>
								</ItemActions>
							</Item>
						)
					})}
				</ItemGroup>
			)}

			{isLastMethod ? (
				<Alert>
					<Trash2Icon />
					<AlertTitle>Your only sign-in method</AlertTitle>
					<AlertDescription>{LAST_SIGN_IN_METHOD_MESSAGE}</AlertDescription>
				</Alert>
			) : null}

			{actionError ? (
				<Alert variant="destructive">
					<Trash2Icon />
					<AlertTitle>Could not update linked accounts</AlertTitle>
					<AlertDescription>{actionError}</AlertDescription>
				</Alert>
			) : null}

			<div className="space-y-2">
				<h4 className="text-sm font-medium">Link another sign-in method</h4>
				{linkable.length === 0 ? (
					<p className="text-sm text-muted-foreground">
						{providers.length === 0
							? 'No other sign-in providers are configured on this server.'
							: 'Every configured sign-in method is already linked.'}
					</p>
				) : (
					<ItemGroup>
						{linkable.map((provider) => (
							<Item key={provider.id} variant="outline">
								<ItemMedia variant="icon">
									<ProviderIcon providerId={provider.id} />
								</ItemMedia>
								<ItemContent>
									<ItemTitle>{provider.label}</ItemTitle>
									<ItemDescription>Connect {provider.label} to sign in with it.</ItemDescription>
								</ItemContent>
								<ItemActions>
									<Button
										variant="outline"
										size="sm"
										disabled={linking !== null || unlinking !== null}
										onClick={() => void link(provider.id)}
									>
										<Link2Icon className="mr-1.5 size-3.5" />
										Link {provider.label}
									</Button>
								</ItemActions>
							</Item>
						))}
					</ItemGroup>
				)}
			</div>
		</section>
	)
}
