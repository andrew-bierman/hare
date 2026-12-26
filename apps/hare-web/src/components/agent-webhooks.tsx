// Inbound Standard Webhooks endpoint settings for an agent.
// Shows the effective URL, enabled state, and last delivery status; reveals the signing secret once on creation/rotation.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, CopyIcon, RefreshCwIcon, Trash2Icon, WebhookIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { ConfirmButton } from '@/components/confirm-button'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { LocalDateTime } from '@/components/local-time'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { Switch } from '@/components/ui/switch'
import {
	agentWebhookQuery,
	createOrRotateWebhook,
	deleteWebhook,
	setWebhookEnabled,
} from '@/lib/agent-webhooks'

function statusBadge(status: 'accepted' | 'duplicate' | 'rejected' | null) {
	switch (status) {
		case 'accepted':
			return <Badge variant="secondary">Accepted</Badge>
		case 'duplicate':
			return <Badge variant="outline">Duplicate ignored</Badge>
		case 'rejected':
			return <Badge variant="destructive">Rejected</Badge>
		default:
			return <Badge variant="outline">No deliveries yet</Badge>
	}
}

export function AgentWebhooks({
	orgId,
	agentId,
	canEdit,
	workflow,
}: {
	orgId: string
	agentId: string
	canEdit: boolean
	/** The saved workflow events start, or null when they wake the main thread. */
	workflow: string | null
}) {
	const queryClient = useQueryClient()
	const query = useQuery(agentWebhookQuery(orgId, agentId))
	const [revealedSecret, setRevealedSecret] = useState<string | null>(null)
	const [copied, setCopied] = useState<'url' | 'secret' | null>(null)

	const copyText = async (text: string, which: 'url' | 'secret') => {
		try {
			await navigator.clipboard.writeText(text)
			setCopied(which)
			setTimeout(() => setCopied((cur) => (cur === which ? null : cur)), 1500)
		} catch {
			toast.error('Could not copy to clipboard.')
		}
	}

	const rotate = useMutation({
		mutationFn: () => createOrRotateWebhook(orgId, agentId),
		onSuccess: (next) => {
			setRevealedSecret(next.secret)
			const { secret: _secret, ...publicState } = next
			queryClient.setQueryData(agentWebhookQuery(orgId, agentId).queryKey, publicState)
			toast.success(
				query.data?.configured ? 'Webhook secret rotated.' : 'Webhook endpoint created.',
			)
		},
		onError: (error) => toast.error(error.message),
	})

	const toggle = useMutation({
		mutationFn: (enabled: boolean) => setWebhookEnabled(orgId, agentId, enabled),
		onSuccess: (next) => {
			queryClient.setQueryData(agentWebhookQuery(orgId, agentId).queryKey, next)
			toast.success(next.enabled ? 'Webhook endpoint enabled.' : 'Webhook endpoint disabled.')
		},
		onError: (error) => toast.error(error.message),
	})

	const remove = useMutation({
		mutationFn: () => deleteWebhook(orgId, agentId),
		onSuccess: () => {
			setRevealedSecret(null)
			void queryClient.invalidateQueries({ queryKey: agentWebhookQuery(orgId, agentId).queryKey })
			toast.success('Webhook endpoint deleted.')
		},
		onError: (error) => toast.error(error.message),
	})

	if (query.isPending) {
		return (
			<div className="flex items-center gap-2 text-sm text-muted-foreground">
				<Spinner />
				Loading webhook settings…
			</div>
		)
	}

	if (query.isError) {
		return (
			<Alert variant="destructive">
				<AlertTitle>Could not load webhook settings</AlertTitle>
				<AlertDescription>{query.error.message}</AlertDescription>
			</Alert>
		)
	}

	const endpoint = query.data

	return (
		<FieldSet>
			<FieldLegend>Inbound webhooks</FieldLegend>
			<FieldDescription>
				Receive signed Standard Webhooks requests (`webhook-id`, `webhook-timestamp`,
				`webhook-signature` with `v1,&lt;base64&gt;`){' '}
				{workflow === null
					? 'to wake this agent in your main thread. Events arriving during a voice call are held until hangup.'
					: `to start the ${workflow} workflow, with the event as its input.`}
			</FieldDescription>

			{revealedSecret && (
				<Alert>
					<WebhookIcon />
					<AlertTitle>Copy your signing secret now</AlertTitle>
					<AlertDescription className="space-y-2">
						<p>This secret is shown only once. Leaving this tab hides it for good.</p>
						<div className="flex items-center gap-2">
							<Input
								readOnly
								value={revealedSecret}
								aria-label="Signing secret"
								autoComplete="off"
								spellCheck={false}
								className="font-mono md:text-xs"
							/>
							<Button
								type="button"
								variant="outline"
								size="icon"
								aria-label="Copy signing secret"
								onClick={() => copyText(revealedSecret, 'secret')}
							>
								{copied === 'secret' ? <CheckIcon /> : <CopyIcon />}
							</Button>
						</div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => setRevealedSecret(null)}
						>
							I&apos;ve saved it
						</Button>
					</AlertDescription>
				</Alert>
			)}

			{!endpoint.configured ? (
				<FieldGroup>
					<FieldDescription>No webhook endpoint is configured for this agent.</FieldDescription>
					{canEdit && (
						<div>
							<Button type="button" disabled={rotate.isPending} onClick={() => rotate.mutate()}>
								{rotate.isPending && <Spinner />}
								Create endpoint
							</Button>
						</div>
					)}
				</FieldGroup>
			) : (
				<FieldGroup>
					<Field>
						<FieldLabel htmlFor="webhook-endpoint-url">Endpoint URL</FieldLabel>
						<div className="flex items-center gap-2">
							<Input
								id="webhook-endpoint-url"
								readOnly
								value={endpoint.url ?? ''}
								className="font-mono md:text-xs"
							/>
							<Button
								type="button"
								variant="outline"
								size="icon"
								aria-label="Copy endpoint URL"
								onClick={() => endpoint.url && copyText(endpoint.url, 'url')}
							>
								{copied === 'url' ? <CheckIcon /> : <CopyIcon />}
							</Button>
						</div>
					</Field>

					<Field orientation="horizontal">
						<FieldLabel htmlFor="webhook-enabled-switch">Enabled</FieldLabel>
						<Switch
							id="webhook-enabled-switch"
							checked={endpoint.enabled}
							disabled={!canEdit || toggle.isPending}
							onCheckedChange={(checked) => toggle.mutate(checked)}
						/>
					</Field>

					<Field>
						<FieldLabel>Last delivery</FieldLabel>
						<div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
							{statusBadge(endpoint.lastStatus)}
							{endpoint.lastReceivedAt && <LocalDateTime value={endpoint.lastReceivedAt} />}
						</div>
					</Field>

					{canEdit && (
						<div className="flex flex-wrap items-center gap-2">
							<ConfirmButton
								label="Rotate secret"
								icon={<RefreshCwIcon />}
								variant="outline"
								title="Rotate the signing secret?"
								description="The current secret stops working right away. Senders are rejected until you give them the new one."
								pending={rotate.isPending}
								onConfirm={() => rotate.mutate()}
							/>
							<ConfirmButton
								label="Delete endpoint"
								icon={<Trash2Icon />}
								title="Delete this webhook endpoint?"
								description="Its URL and signing secret stop working right away. This cannot be undone."
								pending={remove.isPending}
								onConfirm={() => remove.mutate()}
							/>
						</div>
					)}
				</FieldGroup>
			)}
		</FieldSet>
	)
}
