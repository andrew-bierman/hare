// Org BYOK provider keys (plan §6a). The key value only ever lives in local input state and
// the request body; list/add/rotate responses carry masked metadata (last4 + status) only.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, KeyRoundIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import {
	addOrgProviderKey,
	deleteOrgProviderKey,
	orgProviderKeysQuery,
	orgProviderKeysQueryKey,
	type OrgProviderKeyMetadata,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '@/lib/byok'

export const BYOK_KEYS_TITLE = 'Provider keys (BYOK)'
export const BYOK_KEYS_HINT =
	'Use your own provider key instead of Unified Billing credits. Keys are encrypted at rest and never shown again; if a key is missing, revoked, or invalid, requests fail instead of falling back to credits.'

export const BYOK_PROVIDERS = ['google', 'minimax', 'anthropic', 'openai'] as const

export interface ByokKeyFormState {
	provider: string
	apiKey: string
	gatewayId: string
	baseUrl: string
}

export interface ByokKeyProblems {
	provider: string | null
	apiKey: string | null
	gatewayId: string | null
	baseUrl: string | null
}

function isValidHttpUrl(value: string): boolean {
	try {
		const url = new URL(value)
		return url.protocol === 'http:' || url.protocol === 'https:'
	} catch {
		return false
	}
}

export function byokKeyProblems(input: {
	provider: string
	apiKey: string
	gatewayId?: string
	baseUrl?: string
}): ByokKeyProblems {
	const provider = input.provider.trim()
	const apiKey = input.apiKey
	const gatewayId = input.gatewayId?.trim() ?? ''
	const baseUrl = input.baseUrl?.trim() ?? ''
	return {
		provider: !provider
			? 'Enter a provider name.'
			: provider.length > 64
				? 'Provider name must be 64 characters or fewer.'
				: null,
		apiKey: !apiKey
			? 'Enter the provider key.'
			: /[\r\n]/.test(apiKey)
				? 'The key must be a single line.'
				: null,
		gatewayId: gatewayId.length > 64 ? 'Gateway ID must be 64 characters or fewer.' : null,
		baseUrl:
			baseUrl && !isValidHttpUrl(baseUrl)
				? 'Enter a valid URL (e.g. https://api.minimax.io/v1).'
				: null,
	}
}

export function redactByokKey(message: string, apiKey: string): string {
	if (!apiKey) return message
	return message.split(apiKey).join('[redacted]')
}

export function initialByokKeyForm(): ByokKeyFormState {
	return { provider: '', apiKey: '', gatewayId: '', baseUrl: '' }
}

export function afterByokKeySaved(): ByokKeyFormState {
	return { provider: '', apiKey: '', gatewayId: '', baseUrl: '' }
}

export function byokKeyStatusLabel(status: OrgProviderKeyMetadata['status']): string {
	return status === 'active' ? 'Active' : 'Revoked'
}

export function isByokLedgerEntry(entry: {
	credential?: string | null
	meter?: string | null
}): boolean {
	return entry.credential === 'byok' || entry.meter === 'byok_fee'
}

export function byokFeeTotalMicroUsd(
	entries: readonly { meter?: string | null; microUsd: number }[],
): number {
	return entries.filter((e) => e.meter === 'byok_fee').reduce((sum, e) => sum + e.microUsd, 0)
}

export function byokCredentialCount(entries: readonly { credential?: string | null }[]): number {
	return entries.filter((e) => e.credential === 'byok').length
}

function errorMessage(error: unknown, apiKey: string): string {
	const message = error instanceof Error ? error.message : 'Request failed.'
	return redactByokKey(message, apiKey)
}

export function ByokKeysCardView({
	keys,
	loading = false,
	loadError,
	provider,
	apiKey,
	gatewayId = '',
	baseUrl = '',
	onProviderChange,
	onApiKeyChange,
	onGatewayIdChange,
	onBaseUrlChange,
	onSubmit,
	showProblems = false,
	onRotate,
	onTest,
	onDelete,
	disabled = false,
	submitting = false,
}: {
	keys: OrgProviderKeyMetadata[]
	loading?: boolean
	loadError?: string | null
	provider: string
	apiKey: string
	gatewayId?: string
	baseUrl?: string
	onProviderChange?: (next: string) => void
	onApiKeyChange?: (next: string) => void
	onGatewayIdChange?: (next: string) => void
	onBaseUrlChange?: (next: string) => void
	onSubmit?: () => void
	showProblems?: boolean
	onRotate?: (provider: string) => void
	onTest?: (provider: string) => void
	onDelete?: (provider: string) => void
	disabled?: boolean
	submitting?: boolean
}) {
	const id = useId()
	const problems = byokKeyProblems({ provider, apiKey, gatewayId, baseUrl })
	const visibleProblems = showProblems
		? problems
		: { provider: null, apiKey: null, gatewayId: null, baseUrl: null }
	const locked = disabled || submitting
	return (
		<Card data-byok-keys>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<KeyRoundIcon className="size-4" /> {BYOK_KEYS_TITLE}
				</CardTitle>
				<CardDescription>{BYOK_KEYS_HINT}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{loading ? (
					<Skeleton className="h-10 w-full" />
				) : loadError ? (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>Could not load provider keys</EmptyTitle>
							<EmptyDescription>{loadError}</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : keys.length === 0 ? (
					<p className="text-sm text-muted-foreground">No provider keys yet. Add one below.</p>
				) : (
					<ul className="flex flex-col gap-2">
						{keys.map((key) => (
							<li
								key={key.id}
								className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3"
								data-byok-key={key.provider}
							>
								<span className="font-mono text-sm">{key.provider}</span>
								<span className="font-mono text-xs text-muted-foreground">••••{key.last4}</span>
								<Badge variant={key.status === 'active' ? 'secondary' : 'outline'}>
									{byokKeyStatusLabel(key.status)}
								</Badge>
								{key.gatewayId ? (
									<Badge variant="outline" className="font-mono text-xs">
										gateway: {key.gatewayId}
									</Badge>
								) : null}
								{key.baseUrl ? (
									<span className="font-mono text-xs text-muted-foreground">{key.baseUrl}</span>
								) : null}
								{key.verifiedAt ? (
									<span className="text-xs text-muted-foreground">Verified</span>
								) : null}
								<span className="ml-auto flex gap-2">
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={locked}
										onClick={() => onTest?.(key.provider)}
									>
										Test
									</Button>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={locked}
										onClick={() => onRotate?.(key.provider)}
									>
										Rotate
									</Button>
									<Button
										type="button"
										variant="destructive"
										size="sm"
										disabled={locked}
										onClick={() => onDelete?.(key.provider)}
									>
										Delete
									</Button>
								</span>
							</li>
						))}
					</ul>
				)}
				<FieldGroup className="gap-3">
					<Field data-invalid={!!visibleProblems.provider}>
						<FieldLabel htmlFor={`${id}-provider`}>Provider</FieldLabel>
						<Input
							id={`${id}-provider`}
							list={`${id}-provider-list`}
							value={provider}
							placeholder="anthropic"
							autoComplete="off"
							spellCheck={false}
							disabled={locked}
							onChange={(e) => onProviderChange?.(e.target.value)}
						/>
						<datalist id={`${id}-provider-list`}>
							{BYOK_PROVIDERS.map((name) => (
								<option key={name} value={name} />
							))}
						</datalist>
						<div className="flex flex-wrap gap-1.5">
							{BYOK_PROVIDERS.map((name) => (
								<Button
									key={name}
									type="button"
									variant={provider.trim() === name ? 'secondary' : 'outline'}
									size="sm"
									disabled={locked}
									onClick={() => onProviderChange?.(name)}
								>
									{name}
								</Button>
							))}
						</div>
						<FieldDescription>
							Provider name, e.g. google, minimax, anthropic, or openai.
						</FieldDescription>
						{visibleProblems.provider && <FieldError>{visibleProblems.provider}</FieldError>}
					</Field>
					<Field data-invalid={!!visibleProblems.apiKey}>
						<FieldLabel htmlFor={`${id}-api-key`}>Provider key</FieldLabel>
						<Input
							id={`${id}-api-key`}
							type="password"
							value={apiKey}
							placeholder="Enter the provider key"
							autoComplete="new-password"
							spellCheck={false}
							disabled={locked}
							onChange={(e) => onApiKeyChange?.(e.target.value)}
							onKeyDown={(e) => {
								if (e.key !== 'Enter') return
								e.preventDefault()
								onSubmit?.()
							}}
						/>
						<FieldDescription>
							Masked, cleared after submit, and never returned by the API.
						</FieldDescription>
						{visibleProblems.apiKey && <FieldError>{visibleProblems.apiKey}</FieldError>}
					</Field>
					<Field data-invalid={!!visibleProblems.gatewayId}>
						<FieldLabel htmlFor={`${id}-gateway-id`}>Gateway ID (optional)</FieldLabel>
						<Input
							id={`${id}-gateway-id`}
							value={gatewayId}
							placeholder="my-gateway"
							autoComplete="off"
							spellCheck={false}
							disabled={locked}
							onChange={(e) => onGatewayIdChange?.(e.target.value)}
						/>
						<FieldDescription>
							Optional Cloudflare AI Gateway ID override (defaults to deployment gateway).
						</FieldDescription>
						{visibleProblems.gatewayId && <FieldError>{visibleProblems.gatewayId}</FieldError>}
					</Field>
					<Field data-invalid={!!visibleProblems.baseUrl}>
						<FieldLabel htmlFor={`${id}-base-url`}>Base URL (optional)</FieldLabel>
						<Input
							id={`${id}-base-url`}
							value={baseUrl}
							placeholder="https://api.minimax.io/v1"
							autoComplete="off"
							spellCheck={false}
							disabled={locked}
							onChange={(e) => onBaseUrlChange?.(e.target.value)}
						/>
						<FieldDescription>
							Optional custom vendor API base URL (defaults to provider standard).
						</FieldDescription>
						{visibleProblems.baseUrl && <FieldError>{visibleProblems.baseUrl}</FieldError>}
					</Field>
					<Field orientation="horizontal">
						<Button type="button" disabled={locked} onClick={() => onSubmit?.()}>
							{submitting && <CheckIcon />}
							Add key
						</Button>
					</Field>
				</FieldGroup>
			</CardContent>
		</Card>
	)
}

export function ByokKeysCard({ orgId, disabled = false }: { orgId: string; disabled?: boolean }) {
	const queryClient = useQueryClient()
	const query = useQuery(orgProviderKeysQuery(orgId))
	const [form, setForm] = useState<ByokKeyFormState>(() => initialByokKeyForm())
	const [rotatingProvider, setRotatingProvider] = useState<string | null>(null)
	const [showProblems, setShowProblems] = useState(false)
	const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(
		null,
	)

	const invalidate = () =>
		queryClient.invalidateQueries({ queryKey: orgProviderKeysQueryKey(orgId) })

	const add = useMutation({
		mutationFn: (input: ByokKeyFormState) =>
			addOrgProviderKey(orgId, input.provider.trim(), input.apiKey, {
				gatewayId: input.gatewayId.trim() || null,
				baseUrl: input.baseUrl.trim() || null,
			}),
		onSuccess: () => {
			void invalidate()
			setForm(afterByokKeySaved())
			setRotatingProvider(null)
			setShowProblems(false)
			setFeedback({ kind: 'success', message: 'Provider key saved (masked).' })
		},
		onError: (error, variables) => {
			setForm((current) => ({ ...current, apiKey: '' }))
			setRotatingProvider(null)
			setFeedback({ kind: 'error', message: errorMessage(error, variables.apiKey) })
		},
	})
	const rotate = useMutation({
		mutationFn: (input: { provider: string; apiKey: string; gatewayId: string; baseUrl: string }) =>
			rotateOrgProviderKey(orgId, input.provider, input.apiKey, {
				gatewayId: input.gatewayId.trim() || null,
				baseUrl: input.baseUrl.trim() || null,
			}),
		onSuccess: () => {
			void invalidate()
			setForm(afterByokKeySaved())
			setRotatingProvider(null)
			setFeedback({ kind: 'success', message: 'Provider key rotated (masked).' })
		},
		onError: (error, variables) =>
			setFeedback({ kind: 'error', message: errorMessage(error, variables.apiKey) }),
	})
	const test = useMutation({
		mutationFn: (provider: string) => testOrgProviderKey(orgId, provider),
		onSuccess: (result, provider) => {
			void invalidate()
			setFeedback(
				result.ok
					? { kind: 'success', message: `Key for ${provider} is valid.` }
					: { kind: 'error', message: `Key for ${provider} is ${result.reason ?? 'invalid'}.` },
			)
		},
		onError: (error) => setFeedback({ kind: 'error', message: errorMessage(error, '') }),
	})
	const remove = useMutation({
		mutationFn: (provider: string) => deleteOrgProviderKey(orgId, provider),
		onSuccess: () => {
			void invalidate()
			setFeedback({ kind: 'success', message: 'Provider key deleted.' })
		},
		onError: (error) => setFeedback({ kind: 'error', message: errorMessage(error, '') }),
	})

	const submit = () => {
		if (disabled || add.isPending || rotate.isPending) return
		setShowProblems(true)
		const problems = byokKeyProblems(form)
		if (problems.provider || problems.apiKey || problems.gatewayId || problems.baseUrl) return
		setFeedback(null)
		if (rotatingProvider)
			rotate.mutate({
				provider: rotatingProvider,
				apiKey: form.apiKey,
				gatewayId: form.gatewayId,
				baseUrl: form.baseUrl,
			})
		else add.mutate(form)
	}

	return (
		<>
			<ByokKeysCardView
				keys={query.data ?? []}
				loading={query.isPending}
				loadError={query.isError ? query.error.message : null}
				provider={form.provider}
				apiKey={form.apiKey}
				gatewayId={form.gatewayId}
				baseUrl={form.baseUrl}
				disabled={disabled}
				submitting={add.isPending || rotate.isPending}
				onProviderChange={(provider) => setForm((c) => ({ ...c, provider }))}
				onApiKeyChange={(apiKey) => setForm((c) => ({ ...c, apiKey }))}
				onGatewayIdChange={(gatewayId) => setForm((c) => ({ ...c, gatewayId }))}
				onBaseUrlChange={(baseUrl) => setForm((c) => ({ ...c, baseUrl }))}
				onSubmit={submit}
				showProblems={showProblems}
				onRotate={(provider) => {
					const existing = (query.data ?? []).find((k) => k.provider === provider)
					setRotatingProvider(provider)
					setForm({
						provider,
						apiKey: '',
						gatewayId: existing?.gatewayId ?? '',
						baseUrl: existing?.baseUrl ?? '',
					})
					setShowProblems(true)
					setFeedback({
						kind: 'success',
						message: `Enter a new key for ${provider} and choose Add key to rotate it.`,
					})
				}}
				onTest={(provider) => test.mutate(provider)}
				onDelete={(provider) => remove.mutate(provider)}
			/>
			{feedback && (
				<div
					role={feedback.kind === 'error' ? 'alert' : 'status'}
					data-byok-feedback={feedback.kind}
				>
					{feedback.kind === 'error' ? <TriangleAlertIcon /> : <CheckIcon />}
					{feedback.message}
				</div>
			)}
		</>
	)
}
