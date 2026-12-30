// Org BYOK provider keys (plan §6a). The key value only ever lives in local input state and
// the request body; list/add/rotate responses carry masked metadata (last4 + status) only.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, KeyRoundIcon, TriangleAlertIcon } from 'lucide-react'
import { memo, useCallback, useMemo, useState } from 'react'
import { ByokKeyFields } from '@/components/byok-key-form'
import { ByokKeysList } from '@/components/byok-keys-list'
import type { FailedQuery } from '@/components/load-error'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import {
	addOrgProviderKey,
	checkProviderConnection,
	deleteOrgProviderKey,
	orgProviderKeysQuery,
	orgProviderKeysQueryKey,
	type OrgProviderKeyMetadata,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '@/lib/byok'
import {
	type ByokKeyFormState,
	byokKeyProblems,
	byokKeyRequest,
	initialByokKeyForm,
	NO_BYOK_KEY_PROBLEMS,
	rotateKeyForm,
} from '@/lib/byok-key-form'
import {
	BYOK_KEYS_HINT,
	BYOK_KEYS_TITLE,
	byokCheckFeedback,
	type ByokFeedback,
	type ByokPendingAction,
	byokTestFeedback,
	redactByokKey,
} from '@/lib/byok-keys-ui'

function errorMessage(error: unknown, form?: ByokKeyFormState): string {
	const message = error instanceof Error ? error.message : 'Request failed.'
	return redactByokKey(message, form ? [form.apiKey.trim(), form.gatewayToken.trim()] : [])
}

const EMPTY_KEYS: OrgProviderKeyMetadata[] = []

export const ByokKeysCardView = memo(function ByokKeysCardView({
	keys,
	loading = false,
	failed,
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
	failed?: FailedQuery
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
	const savedProviders = useMemo(() => keys.map((key) => key.provider), [keys])
	const problems = showProblems
		? byokKeyProblems(form, rotating ? [] : savedProviders)
		: NO_BYOK_KEY_PROBLEMS
	const locked = disabled || submitting || checking || pending !== null
	return (
		<Card data-byok-keys>
			<CardHeader>
				<CardTitle className="flex items-center gap-2">
					<KeyRoundIcon className="size-4" /> {BYOK_KEYS_TITLE}
				</CardTitle>
				<CardDescription>{BYOK_KEYS_HINT}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<ByokKeysList
					keys={keys}
					loading={loading}
					failed={failed}
					locked={locked}
					pending={pending}
					onTest={onTest}
					onRotate={onRotate}
					onDelete={onDelete}
				/>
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
})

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
		onError: (error, formState) => {
			setForm((current) => ({ ...current, apiKey: '', gatewayToken: '' }))
			setRotatingProvider(null)
			setFeedback({ kind: 'error', message: errorMessage(error, formState) })
		},
	})
	const rotate = useMutation({
		mutationFn: (input: ByokKeyFormState) => rotateOrgProviderKey(orgId, byokKeyRequest(input)),
		onSuccess: () => {
			void invalidate()
			resetForm()
			setFeedback({ kind: 'success', message: 'Provider key rotated (masked).' })
		},
		onError: (error, formState) =>
			setFeedback({ kind: 'error', message: errorMessage(error, formState) }),
	})
	const [checking, setChecking] = useState(false)
	const runCheck = async (input: ByokKeyFormState) => {
		setChecking(true)
		try {
			const result = await checkProviderConnection(orgId, byokKeyRequest(input))
			setFeedback(byokCheckFeedback(input, result))
		} catch (error) {
			setFeedback({ kind: 'error', message: errorMessage(error, input) })
		} finally {
			setChecking(false)
		}
	}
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
		if (disabled || submitting || checking || pending) return
		setShowProblems(true)
		const saved = rotatingProvider ? [] : (query.data ?? []).map((key) => key.provider)
		if (Object.values(byokKeyProblems(form, saved)).some((problem) => problem !== null)) return
		setFeedback(null)
		action(form)
	}

	const keys = query.data ?? EMPTY_KEYS
	const handleRotate = useCallback(
		(provider: string) => {
			const existing = keys.find((k) => k.provider === provider)
			if (!existing) return
			setRotatingProvider(provider)
			setForm(rotateKeyForm(existing))
			setShowProblems(false)
			setFeedback(null)
		},
		[keys],
	)
	const handleTest = useCallback(
		(provider: string) => {
			setFeedback(null)
			test.mutate(provider)
		},
		[test],
	)
	const handleDelete = useCallback(
		(provider: string) => {
			setFeedback(null)
			remove.mutate(provider)
		},
		[remove],
	)

	return (
		<ByokKeysCardView
			keys={keys}
			loading={query.isPending}
			failed={query.isError ? query : undefined}
			form={form}
			disabled={disabled}
			submitting={submitting}
			checking={checking}
			rotatingProvider={rotatingProvider}
			pending={pending}
			feedback={feedback}
			onFormChange={(patch) => {
				if (patch.kind) setShowProblems(false)
				setForm((current) => ({ ...current, ...patch }))
			}}
			onSubmit={() => withValidForm(rotatingProvider ? rotate.mutate : add.mutate)}
			onCheck={() => withValidForm((input) => void runCheck(input))}
			showProblems={showProblems}
			onRotate={handleRotate}
			onCancelRotate={() => {
				resetForm()
				setFeedback(null)
			}}
			onTest={handleTest}
			onDelete={handleDelete}
		/>
	)
}
