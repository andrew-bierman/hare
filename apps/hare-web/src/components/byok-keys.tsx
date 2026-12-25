// Org BYOK provider keys (plan §6a). The key value only ever lives in local input state and
// the request body; list/add/rotate responses carry masked metadata (last4 + status) only.
import { byokProviderNameProblem, isByokVendor } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, KeyRoundIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { ConfirmButton } from '@/components/confirm-button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
	addOrgProviderKey,
	deleteOrgProviderKey,
	orgProviderKeysQuery,
	orgProviderKeysQueryKey,
	type ByokKeyTestResult,
	type OrgProviderKeyMetadata,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '@/lib/byok'

export const BYOK_KEYS_TITLE = 'Provider keys (BYOK)'
export const BYOK_KEYS_HINT =
	'Add as many provider keys and gateways of your own as you need, each under its own name. Hare does not bill model usage that runs on them: your provider does, and it needs no Hare credits. Keys are encrypted at rest and never shown again; if a saved key is revoked or invalid, requests fail instead of falling back to credits. Without a saved key, requests use credits.'

export const BYOK_PROVIDERS = ['google', 'minimax', 'anthropic', 'openai'] as const

/**
 * A gateway the customer runs or pays for themselves: a provider name of their choosing plus the base
 * URL requests go to. `<…>` parts are placeholders the form refuses until they are filled in.
 */
export const BYOK_GATEWAY_PRESETS = [
	{ label: 'OpenRouter', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
	{
		label: 'Cloudflare AI Gateway',
		provider: 'cfgateway',
		baseUrl: 'https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/openai',
	},
	{ label: 'LiteLLM', provider: 'litellm', baseUrl: 'https://<your-litellm-host>/v1' },
] as const

/**
 * `base`, or `base-2`, `base-3`… when that name is taken: each saved provider has its own name, so a
 * second gateway of the same kind is added beside the first instead of replacing its key.
 */
export function freeProviderName(base: string, existing: readonly string[]): string {
	if (!existing.includes(base)) return base
	for (let n = 2; ; n++) {
		const name = `${base}-${n}`
		if (!existing.includes(name)) return name
	}
}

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

export interface ByokFeedback {
	kind: 'success' | 'error'
	message: string
}

/** The row action in flight, so its row can show it and conflicting actions can lock. */
export interface ByokPendingAction {
	action: 'test' | 'delete'
	provider: string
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
	/** Names already saved, when adding: a new key under one of them would replace it. */
	existingProviders?: readonly string[]
}): ByokKeyProblems {
	const provider = input.provider.trim()
	const apiKey = input.apiKey
	const gatewayId = input.gatewayId?.trim() ?? ''
	const baseUrl = input.baseUrl?.trim() ?? ''
	return {
		provider:
			byokProviderNameProblem(provider) ??
			(input.existingProviders?.includes(provider)
				? `A key named ${provider} is already saved. Rotate it, or use another name (e.g. ${freeProviderName(provider, input.existingProviders)}) to add another.`
				: null),
		apiKey: !apiKey
			? 'Enter the provider key.'
			: /[\r\n]/.test(apiKey)
				? 'The key must be a single line.'
				: null,
		gatewayId: gatewayId.length > 64 ? 'Gateway ID must be 64 characters or fewer.' : null,
		baseUrl: baseUrl
			? /[<>]/.test(baseUrl)
				? 'Replace the <placeholders> in the URL with your own values.'
				: !isValidHttpUrl(baseUrl)
					? 'Enter a valid URL (e.g. https://api.minimax.io/v1).'
					: null
			: // Only a known vendor has an API of its own to fall back to.
				!byokProviderNameProblem(provider) && !isByokVendor(provider) && !gatewayId
				? 'A provider of your own needs a base URL: the endpoint of your gateway.'
				: null,
	}
}

/** What a key test found, in the admin's words. The provider's detail never holds the key. */
export function byokTestFeedback(provider: string, result: ByokKeyTestResult): ByokFeedback {
	if (result.ok) return { kind: 'success', message: `Key for ${provider} works.` }
	const detail = result.detail ? ` ${result.detail}` : ''
	switch (result.reason) {
		case 'unreachable':
			return {
				kind: 'error',
				message: `Could not check the ${provider} key: its endpoint is unreachable.${detail}`,
			}
		case 'invalid':
			return { kind: 'error', message: `The ${provider} key was refused.${detail}` }
		default:
			return { kind: 'error', message: `Key for ${provider} is ${result.reason ?? 'invalid'}.` }
	}
}

export function redactByokKey(message: string, apiKey: string): string {
	if (!apiKey) return message
	return message.split(apiKey).join('[redacted]')
}

export function initialByokKeyForm(): ByokKeyFormState {
	return { provider: '', apiKey: '', gatewayId: '', baseUrl: '' }
}

export function byokKeyStatusLabel(status: OrgProviderKeyMetadata['status']): string {
	return status === 'active' ? 'Active' : 'Revoked'
}

/** With no stored key, models with a catalog price run on credits and custom models without one are refused. */
export function byokDeleteDescription(provider: string): string {
	return `Agents stop using this key. ${provider} models with a Hare price are billed to your credits instead. Agents using a custom model that relies on this key stop working until you change their model or add a new key. The stored key cannot be recovered.`
}

export function isByokLedgerEntry(entry: {
	credential?: string | null
	meter?: string | null
}): boolean {
	return entry.credential === 'byok' || entry.meter === 'byok_fee'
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
	rotatingProvider = null,
	onCancelRotate,
	pending = null,
	feedback = null,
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
	rotatingProvider?: string | null
	onCancelRotate?: () => void
	pending?: ByokPendingAction | null
	feedback?: ByokFeedback | null
}) {
	const id = useId()
	const rotating = rotatingProvider !== null
	const savedProviders = keys.map((key) => key.provider)
	const problems = byokKeyProblems({
		provider,
		apiKey,
		gatewayId,
		baseUrl,
		existingProviders: rotating ? [] : savedProviders,
	})
	const visibleProblems = showProblems
		? problems
		: { provider: null, apiKey: null, gatewayId: null, baseUrl: null }
	const locked = disabled || submitting || pending !== null
	const isPending = (action: ByokPendingAction['action'], target: string) =>
		pending?.action === action && pending.provider === target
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
								aria-busy={pending?.provider === key.provider}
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
										{isPending('test', key.provider) && <Spinner />}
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
									<ConfirmButton
										label="Delete"
										size="sm"
										title={`Delete the ${key.provider} key?`}
										description={byokDeleteDescription(key.provider)}
										pending={isPending('delete', key.provider)}
										disabled={locked}
										onConfirm={() => onDelete?.(key.provider)}
									/>
								</span>
							</li>
						))}
					</ul>
				)}
				{feedback && (
					<Alert
						variant={feedback.kind === 'error' ? 'destructive' : 'default'}
						role={feedback.kind === 'error' ? 'alert' : 'status'}
						data-byok-feedback={feedback.kind}
					>
						{feedback.kind === 'error' ? <TriangleAlertIcon /> : <CheckIcon />}
						<AlertDescription className="break-words">{feedback.message}</AlertDescription>
					</Alert>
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
							disabled={locked || rotating}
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
									disabled={locked || rotating}
									onClick={() => onProviderChange?.(name)}
								>
									{name}
								</Button>
							))}
						</div>
						<FieldDescription role="status">
							{rotating
								? `Enter a new key for ${rotatingProvider} and choose Rotate key to replace the current one.`
								: 'A vendor (google, minimax, anthropic, openai) or any name you choose for a gateway or provider of your own; add as many as you like, one key per name (two Cloudflare gateways: cfgateway and cfgateway-2). Agents use its models as <provider>/<model>.'}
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
						<FieldLabel htmlFor={`${id}-gateway-id`}>
							Hare-hosted AI Gateway ID (optional)
						</FieldLabel>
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
							Routes this provider through another Cloudflare AI Gateway on this Hare deployment’s
							account instead of its default. For a gateway on your own account, use Base URL; a
							base URL takes precedence over this ID.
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
							Requests go straight to this endpoint with your key: a vendor API, or your own gateway
							(OpenRouter, LiteLLM, a Cloudflare AI Gateway on your account). It is called as an
							OpenAI-compatible API unless the provider is anthropic or google, or the URL is
							Anthropic’s API or has an /anthropic path. Leave blank to use the vendor’s standard
							API.
						</FieldDescription>
						<div className="flex flex-wrap items-center gap-1.5" data-byok-gateway-presets>
							<span className="text-muted-foreground text-xs">Your own gateway:</span>
							{BYOK_GATEWAY_PRESETS.map((preset) => (
								<Button
									key={preset.provider}
									type="button"
									variant={baseUrl.trim() === preset.baseUrl ? 'secondary' : 'outline'}
									size="sm"
									disabled={locked}
									onClick={() => {
										if (!rotating) {
											onProviderChange?.(freeProviderName(preset.provider, savedProviders))
										}
										onBaseUrlChange?.(preset.baseUrl)
									}}
								>
									{preset.label}
								</Button>
							))}
						</div>
						{visibleProblems.baseUrl && <FieldError>{visibleProblems.baseUrl}</FieldError>}
					</Field>
					<Field orientation="horizontal">
						<Button type="button" disabled={locked} onClick={() => onSubmit?.()}>
							{submitting && <Spinner />}
							{rotating ? 'Rotate key' : 'Add key'}
						</Button>
						{rotating && (
							<Button
								type="button"
								variant="outline"
								disabled={locked}
								onClick={() => onCancelRotate?.()}
							>
								Cancel
							</Button>
						)}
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
	const [feedback, setFeedback] = useState<ByokFeedback | null>(null)

	const invalidate = () =>
		queryClient.invalidateQueries({ queryKey: orgProviderKeysQueryKey(orgId) })

	const resetForm = () => {
		setForm(initialByokKeyForm())
		setRotatingProvider(null)
		setShowProblems(false)
	}

	const add = useMutation({
		mutationFn: (input: ByokKeyFormState) =>
			addOrgProviderKey(orgId, input.provider.trim(), input.apiKey, {
				gatewayId: input.gatewayId.trim() || null,
				baseUrl: input.baseUrl.trim() || null,
			}),
		onSuccess: () => {
			void invalidate()
			resetForm()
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
			resetForm()
			setFeedback({ kind: 'success', message: 'Provider key rotated (masked).' })
		},
		onError: (error, variables) =>
			setFeedback({ kind: 'error', message: errorMessage(error, variables.apiKey) }),
	})
	const test = useMutation({
		mutationFn: (provider: string) => testOrgProviderKey(orgId, provider),
		onSuccess: (result, provider) => {
			void invalidate()
			setFeedback(byokTestFeedback(provider, result))
		},
		onError: (error) => setFeedback({ kind: 'error', message: errorMessage(error, '') }),
	})
	const remove = useMutation({
		mutationFn: (provider: string) => deleteOrgProviderKey(orgId, provider),
		onSuccess: (_result, provider) => {
			void invalidate()
			if (rotatingProvider === provider) resetForm()
			setFeedback({ kind: 'success', message: `Key for ${provider} deleted.` })
		},
		onError: (error) => setFeedback({ kind: 'error', message: errorMessage(error, '') }),
	})

	const submitting = add.isPending || rotate.isPending
	const pending: ByokPendingAction | null = test.isPending
		? { action: 'test', provider: test.variables }
		: remove.isPending
			? { action: 'delete', provider: remove.variables }
			: null

	const submit = () => {
		if (disabled || submitting || pending) return
		setShowProblems(true)
		const problems = byokKeyProblems({
			...form,
			existingProviders: rotatingProvider ? [] : (query.data ?? []).map((key) => key.provider),
		})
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
		<ByokKeysCardView
			keys={query.data ?? []}
			loading={query.isPending}
			loadError={query.isError ? query.error.message : null}
			provider={form.provider}
			apiKey={form.apiKey}
			gatewayId={form.gatewayId}
			baseUrl={form.baseUrl}
			disabled={disabled}
			submitting={submitting}
			rotatingProvider={rotatingProvider}
			pending={pending}
			feedback={feedback}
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
				setShowProblems(false)
				setFeedback(null)
			}}
			onCancelRotate={() => {
				resetForm()
				setFeedback(null)
			}}
			onTest={(provider) => {
				setFeedback(null)
				test.mutate(provider)
			}}
			onDelete={(provider) => {
				setFeedback(null)
				remove.mutate(provider)
			}}
		/>
	)
}
