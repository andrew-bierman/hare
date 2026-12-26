// Org BYOK provider keys (plan §6a). The key value only ever lives in local input state and
// the request body; list/add/rotate responses carry masked metadata (last4 + status) only.
import { parseCloudflareGatewayUrl } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, KeyRoundIcon, TriangleAlertIcon } from 'lucide-react'
import { useState } from 'react'
import {
	ByokKeyFields,
	type ByokKeyFormState,
	byokKeyProblems,
	byokKeyRequest,
	initialByokKeyForm,
	NO_BYOK_KEY_PROBLEMS,
	rotateKeyForm,
} from '@/components/byok-key-form'
import { ConfirmButton } from '@/components/confirm-button'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Field } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import {
	addOrgProviderKey,
	checkProviderConnection,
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
	'Add as many provider keys and gateways of your own as you need. Hare does not bill model usage that runs on them: your provider does. Keys are encrypted and never shown again. If a saved key stops working, requests fail instead of using your credits.'

export interface ByokFeedback {
	kind: 'success' | 'error'
	message: string
}

/** The row action in flight, so its row can show it and conflicting actions can lock. */
export interface ByokPendingAction {
	action: 'test' | 'delete'
	provider: string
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

/** What a test of an unsaved form found. A gateway checks its own token, never the provider key beside it. */
export function byokCheckFeedback(form: ByokKeyFormState, result: ByokKeyTestResult): ByokFeedback {
	const provider = form.provider.trim()
	if (!result.ok) return byokTestFeedback(provider, result)
	const untested =
		form.kind === 'cloudflare' && form.apiKey.trim()
			? ' The provider key is checked when an agent first uses it.'
			: ''
	return { kind: 'success', message: `${provider} is connected but not saved yet.${untested}` }
}

export function redactByokKey(message: string, secrets: readonly string[]): string {
	return secrets.filter(Boolean).reduce((text, s) => text.split(s).join('[redacted]'), message)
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

function errorMessage(error: unknown, form?: ByokKeyFormState): string {
	const message = error instanceof Error ? error.message : 'Request failed.'
	return redactByokKey(message, form ? [form.apiKey.trim(), form.gatewayToken.trim()] : [])
}

/** Where a saved key's requests go, in the admin's words: a gateway of their own, or its base URL. */
function KeyEndpoint({ baseUrl }: { baseUrl: string }) {
	const gateway = parseCloudflareGatewayUrl(baseUrl)
	if (!gateway) {
		return <span className="font-mono text-xs text-muted-foreground">{baseUrl}</span>
	}
	return (
		<>
			<Badge variant="outline">Cloudflare AI Gateway: {gateway.gatewayId}</Badge>
			{!gateway.unified && (
				<span className="text-xs text-muted-foreground">
					One provider only ({baseUrl.split('/').slice(6).join('/')}). To use them all, add the
					gateway again as a Cloudflare AI Gateway.
				</span>
			)}
		</>
	)
}

export function ByokKeysCardView({
	keys,
	loading = false,
	loadError,
	form,
	onFormChange,
	onSubmit,
	onCheck,
	showProblems = false,
	onRotate,
	onTest,
	onDelete,
	disabled = false,
	submitting = false,
	checking = false,
	rotatingProvider = null,
	onCancelRotate,
	pending = null,
	feedback = null,
}: {
	keys: OrgProviderKeyMetadata[]
	loading?: boolean
	loadError?: string | null
	form: ByokKeyFormState
	onFormChange?: (patch: Partial<ByokKeyFormState>) => void
	onSubmit?: () => void
	/** Tests what is in the form, before it is saved. */
	onCheck?: () => void
	showProblems?: boolean
	onRotate?: (provider: string) => void
	onTest?: (provider: string) => void
	onDelete?: (provider: string) => void
	disabled?: boolean
	submitting?: boolean
	checking?: boolean
	rotatingProvider?: string | null
	onCancelRotate?: () => void
	pending?: ByokPendingAction | null
	feedback?: ByokFeedback | null
}) {
	const rotating = rotatingProvider !== null
	const savedProviders = keys.map((key) => key.provider)
	const problems = showProblems
		? byokKeyProblems(form, rotating ? [] : savedProviders)
		: NO_BYOK_KEY_PROBLEMS
	const locked = disabled || submitting || checking || pending !== null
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
								{key.baseUrl ? <KeyEndpoint baseUrl={key.baseUrl} /> : null}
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
										Test connection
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
				<ByokKeyFields
					form={form}
					problems={problems}
					disabled={locked}
					rotating={rotating}
					savedProviders={savedProviders}
					onChange={(patch) => onFormChange?.(patch)}
					onSubmit={() => onSubmit?.()}
				/>
				<Field orientation="horizontal">
					<Button type="button" disabled={locked} onClick={() => onSubmit?.()}>
						{submitting && <Spinner />}
						{rotating ? 'Rotate key' : 'Add key'}
					</Button>
					<Button type="button" variant="outline" disabled={locked} onClick={() => onCheck?.()}>
						{checking && <Spinner />}
						Test connection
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
		mutationFn: (input: ByokKeyFormState) => addOrgProviderKey(orgId, byokKeyRequest(input)),
		onSuccess: (key) => {
			void invalidate()
			resetForm()
			setFeedback({
				kind: 'success',
				message: `${key.provider} saved. Pick its models in an agent’s settings, or type any model ID there.`,
			})
		},
		onError: (error, form) => {
			setForm((current) => ({ ...current, apiKey: '', gatewayToken: '' }))
			setRotatingProvider(null)
			setFeedback({ kind: 'error', message: errorMessage(error, form) })
		},
	})
	const rotate = useMutation({
		mutationFn: (input: ByokKeyFormState) => rotateOrgProviderKey(orgId, byokKeyRequest(input)),
		onSuccess: () => {
			void invalidate()
			resetForm()
			setFeedback({ kind: 'success', message: 'Provider key rotated (masked).' })
		},
		onError: (error, form) => setFeedback({ kind: 'error', message: errorMessage(error, form) }),
	})
	const check = useMutation({
		mutationFn: (input: ByokKeyFormState) => checkProviderConnection(orgId, byokKeyRequest(input)),
		onSuccess: (result, form) => setFeedback(byokCheckFeedback(form, result)),
		onError: (error, form) => setFeedback({ kind: 'error', message: errorMessage(error, form) }),
	})
	const test = useMutation({
		mutationFn: (provider: string) => testOrgProviderKey(orgId, provider),
		onSuccess: (result, provider) => {
			void invalidate()
			setFeedback(byokTestFeedback(provider, result))
		},
		onError: (error) => setFeedback({ kind: 'error', message: errorMessage(error) }),
	})
	const remove = useMutation({
		mutationFn: (provider: string) => deleteOrgProviderKey(orgId, provider),
		onSuccess: (_result, provider) => {
			void invalidate()
			if (rotatingProvider === provider) resetForm()
			setFeedback({ kind: 'success', message: `Key for ${provider} deleted.` })
		},
		onError: (error) => setFeedback({ kind: 'error', message: errorMessage(error) }),
	})

	const submitting = add.isPending || rotate.isPending
	const pending: ByokPendingAction | null = test.isPending
		? { action: 'test', provider: test.variables }
		: remove.isPending
			? { action: 'delete', provider: remove.variables }
			: null

	/** Runs `action` with the form once nothing in it needs fixing. */
	const withValidForm = (action: (form: ByokKeyFormState) => void) => {
		if (disabled || submitting || check.isPending || pending) return
		setShowProblems(true)
		const saved = rotatingProvider ? [] : (query.data ?? []).map((key) => key.provider)
		if (Object.values(byokKeyProblems(form, saved)).some((problem) => problem !== null)) return
		setFeedback(null)
		action(form)
	}

	return (
		<ByokKeysCardView
			keys={query.data ?? []}
			loading={query.isPending}
			loadError={query.isError ? query.error.message : null}
			form={form}
			disabled={disabled}
			submitting={submitting}
			checking={check.isPending}
			rotatingProvider={rotatingProvider}
			pending={pending}
			feedback={feedback}
			onFormChange={(patch) => {
				if (patch.kind) setShowProblems(false)
				setForm((current) => ({ ...current, ...patch }))
			}}
			onSubmit={() => withValidForm(rotatingProvider ? rotate.mutate : add.mutate)}
			onCheck={() => withValidForm(check.mutate)}
			showProblems={showProblems}
			onRotate={(provider) => {
				const existing = (query.data ?? []).find((k) => k.provider === provider)
				if (!existing) return
				setRotatingProvider(provider)
				setForm(rotateKeyForm(existing))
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
