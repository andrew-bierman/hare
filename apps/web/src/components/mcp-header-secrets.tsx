// Per-server static HTTP header secret control for the MCP servers section. The secret value only ever lives in
// local input state and the PUT request body; the API never returns it, it is never written into
// AgentDefinitionV1, and status/header fields render only the configured metadata.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { ConfirmButton } from '@/components/confirm-button'
import { type FailedQuery, LoadError } from '@/components/load-error'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import {
	deleteMcpHeaderSecret,
	mcpHeaderSecretQuery,
	putMcpHeaderSecret,
	type McpHeaderSecretStatus,
} from '@/lib/mcp-header-secrets'

export const MCP_HEADER_SECRET_TITLE = 'Static HTTP header secret'
export const MCP_HEADER_SECRET_HINT =
	'Sent with every request to this MCP server. The stored secret is never shown again; the header name is public metadata.'
export const MCP_HEADER_NAME_MAX = 256
const MCP_HEADER_NAME_PATTERN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export interface McpHeaderSecretFormState {
	headerName: string
	secret: string
}

export interface McpHeaderSecretProblems {
	headerName: string | null
	secret: string | null
}

export interface McpHeaderSecretFeedback {
	kind: 'success' | 'error'
	message: string
}

/** Validates the pair the PUT endpoint accepts: HTTP token header name plus one-line non-empty value. */
export function headerSecretProblems(input: McpHeaderSecretFormState): McpHeaderSecretProblems {
	const headerName = input.headerName.trim()
	let headerNameProblem: string | null = null
	if (!headerName) {
		headerNameProblem = 'Enter a header name.'
	} else if (headerName.length > MCP_HEADER_NAME_MAX) {
		headerNameProblem = `Header name must be ${MCP_HEADER_NAME_MAX} characters or fewer.`
	} else if (!MCP_HEADER_NAME_PATTERN.test(headerName)) {
		headerNameProblem =
			'Use HTTP header name characters only: letters, digits, and ! # $ % & * + - . ^ _ ` | ~.'
	}
	const secretProblem = !input.secret
		? 'Enter the secret value.'
		: /[\r\n]/.test(input.secret)
			? 'The secret must be a single line.'
			: null
	return { headerName: headerNameProblem, secret: secretProblem }
}

/** Form state when a server's status loads (or after it is cleared). The secret is always blank. */
export function initialMcpHeaderSecretForm(
	status: Pick<McpHeaderSecretStatus, 'configured' | 'headerName'> | null | undefined,
	suggestedHeaderName?: string,
): McpHeaderSecretFormState {
	return {
		headerName: status?.configured ? (status.headerName ?? '') : (suggestedHeaderName ?? ''),
		secret: '',
	}
}

/** Form state after a successful save: adopt the returned header name and drop the secret value. */
export function afterMcpSecretSaved(
	status: Pick<McpHeaderSecretStatus, 'configured' | 'headerName'>,
): McpHeaderSecretFormState {
	return {
		headerName: status.configured ? (status.headerName ?? '') : '',
		secret: '',
	}
}

/** Replaces any occurrence of a submitted secret in an error message before it can be shown. */
export function redactHeaderSecret(message: string, secret: string): string {
	if (!secret) return message
	return message.split(secret).join('[redacted]')
}

export interface McpHeaderSecretControlViewProps {
	serverName: string
	status?: McpHeaderSecretStatus | null
	loading?: boolean
	failed?: FailedQuery
	headerName: string
	secret: string
	onHeaderNameChange?: (next: string) => void
	onSecretChange?: (next: string) => void
	onSubmit?: () => void
	onClear?: () => void
	disabled?: boolean
	editable?: boolean
	saving?: boolean
	clearing?: boolean
	showProblems?: boolean
	feedback?: McpHeaderSecretFeedback | null
}

/** Presentational header-secret control, exported so its markup can be tested without a query client. */
export function McpHeaderSecretControlView({
	serverName,
	status,
	loading = false,
	failed,
	headerName,
	secret,
	onHeaderNameChange,
	onSecretChange,
	onSubmit,
	onClear,
	disabled = false,
	editable = true,
	saving = false,
	clearing = false,
	showProblems = false,
	feedback,
}: McpHeaderSecretControlViewProps) {
	const id = useId()
	const problems = headerSecretProblems({ headerName, secret })
	const locked = disabled || !editable || saving || clearing
	const configured = Boolean(status?.configured)
	const shownHeaderName = status?.configured ? status.headerName : null
	// The control sits inside the agent settings form, where Enter would otherwise save the agent.
	const submitOnEnter = (e: React.KeyboardEvent) => {
		if (e.key !== 'Enter') return
		e.preventDefault()
		onSubmit?.()
	}
	const visibleProblems = showProblems ? problems : { headerName: null, secret: null }

	return (
		<div
			className="mt-2 flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3"
			data-mcp-header-secret-for={serverName}
		>
			<div className="flex flex-wrap items-center gap-2">
				<span className="text-sm font-medium">{MCP_HEADER_SECRET_TITLE}</span>
				{loading ? (
					<Spinner />
				) : status ? (
					<Badge variant={configured ? 'secondary' : 'outline'}>
						{configured ? 'Configured' : 'Not configured'}
					</Badge>
				) : null}
				{shownHeaderName && (
					<span
						className="font-mono text-xs text-muted-foreground"
						data-mcp-header-secret-header-name
					>
						{shownHeaderName}
					</span>
				)}
			</div>
			<FieldDescription>{MCP_HEADER_SECRET_HINT}</FieldDescription>

			{failed ? (
				<LoadError title="Could not load static HTTP header secret" query={failed} />
			) : loading ? (
				<p className="text-sm text-muted-foreground">Loading static HTTP header secret…</p>
			) : (
				<FieldGroup className="gap-3">
					<Field data-invalid={!!visibleProblems.headerName}>
						<FieldLabel htmlFor={`${id}-header-name`}>Header name</FieldLabel>
						<Input
							id={`${id}-header-name`}
							name={`mcp-header-secret-name-${serverName}`}
							value={headerName}
							placeholder="Authorization"
							autoComplete="off"
							autoCapitalize="none"
							spellCheck={false}
							disabled={locked}
							aria-invalid={!!visibleProblems.headerName}
							onChange={(e) => onHeaderNameChange?.(e.target.value)}
							onKeyDown={submitOnEnter}
						/>
						<FieldDescription>
							HTTP header the secret is sent in, for example Authorization or X-Api-Key.
						</FieldDescription>
						{visibleProblems.headerName && <FieldError>{visibleProblems.headerName}</FieldError>}
					</Field>
					<Field data-invalid={!!visibleProblems.secret}>
						<FieldLabel htmlFor={`${id}-secret`}>Header secret</FieldLabel>
						<Input
							id={`${id}-secret`}
							name={`mcp-header-secret-value-${serverName}`}
							type="password"
							value={secret}
							placeholder={
								configured ? 'Enter a new secret to replace it' : 'Enter the secret value'
							}
							autoComplete="new-password"
							spellCheck={false}
							disabled={locked}
							aria-invalid={!!visibleProblems.secret}
							onChange={(e) => onSecretChange?.(e.target.value)}
							onKeyDown={submitOnEnter}
						/>
						<FieldDescription>
							Masked, cleared after submit, and never stored in the agent definition.
						</FieldDescription>
						{visibleProblems.secret && <FieldError>{visibleProblems.secret}</FieldError>}
					</Field>
					<Field orientation="horizontal" className="flex-wrap">
						<Button type="button" disabled={locked} onClick={() => onSubmit?.()}>
							{saving && <Spinner />}
							{configured ? 'Update secret' : 'Set secret'}
						</Button>
						{configured && (
							<ConfirmButton
								label="Clear secret"
								title={`Clear the secret for ${serverName}?`}
								description={`Requests to this server will no longer send ${shownHeaderName ?? 'the header'}. The stored value cannot be recovered.`}
								pending={clearing}
								disabled={locked}
								onConfirm={() => onClear?.()}
							/>
						)}
					</Field>
				</FieldGroup>
			)}

			{feedback && (
				<Alert
					role={feedback.kind === 'error' ? 'alert' : 'status'}
					variant={feedback.kind === 'error' ? 'destructive' : undefined}
					data-mcp-header-secret-feedback={feedback.kind}
				>
					{feedback.kind === 'error' ? <TriangleAlertIcon /> : <CheckIcon />}
					<AlertDescription>{feedback.message}</AlertDescription>
				</Alert>
			)}
		</div>
	)
}

function errorMessage(error: unknown, submittedSecret: string): string {
	const message = error instanceof Error ? error.message : 'Request failed.'
	return redactHeaderSecret(message, submittedSecret)
}

function McpHeaderSecretForm({
	orgId,
	agentId,
	serverName,
	status,
	editable,
	suggestedHeaderName,
}: {
	orgId: string
	agentId: string
	serverName: string
	status: McpHeaderSecretStatus
	editable: boolean
	suggestedHeaderName?: string
}) {
	const queryClient = useQueryClient()
	const queryKey = mcpHeaderSecretQuery(orgId, agentId, serverName).queryKey
	const [form, setForm] = useState<McpHeaderSecretFormState>(() =>
		initialMcpHeaderSecretForm(status, suggestedHeaderName),
	)
	const [showProblems, setShowProblems] = useState(false)
	const [feedback, setFeedback] = useState<McpHeaderSecretFeedback | null>(null)

	const save = useMutation({
		mutationFn: (input: { headerName: string; secret: string }) =>
			putMcpHeaderSecret(orgId, agentId, serverName, input),
		onSuccess: (next) => {
			queryClient.setQueryData(queryKey, next)
			setForm(afterMcpSecretSaved(next))
			setShowProblems(false)
			setFeedback({
				kind: 'success',
				message: `Saved static HTTP header secret for ${serverName} (${next.headerName ?? form.headerName.trim()}).`,
			})
		},
		onError: (error, variables) => {
			// Never leave the entered value around after the request settles.
			setForm((current) => ({ ...current, secret: '' }))
			setShowProblems(false)
			setFeedback({
				kind: 'error',
				message: errorMessage(error, variables.secret),
			})
		},
	})

	const clear = useMutation({
		mutationFn: () => deleteMcpHeaderSecret(orgId, agentId, serverName),
		onSuccess: (next) => {
			queryClient.setQueryData(queryKey, next)
			setForm(initialMcpHeaderSecretForm(next))
			setShowProblems(false)
			setFeedback({
				kind: 'success',
				message: `Cleared static HTTP header secret for ${serverName}.`,
			})
		},
		onError: (error) => {
			setFeedback({ kind: 'error', message: errorMessage(error, '') })
		},
	})

	const submit = () => {
		if (!editable || save.isPending || clear.isPending) return
		setShowProblems(true)
		const problems = headerSecretProblems(form)
		if (problems.headerName || problems.secret) return
		setFeedback(null)
		save.mutate({ headerName: form.headerName.trim(), secret: form.secret })
	}

	return (
		<McpHeaderSecretControlView
			serverName={serverName}
			status={status}
			headerName={form.headerName}
			secret={form.secret}
			editable={editable}
			saving={save.isPending}
			clearing={clear.isPending}
			showProblems={showProblems}
			feedback={feedback}
			onHeaderNameChange={(headerName) => setForm((current) => ({ ...current, headerName }))}
			onSecretChange={(secret) => setForm((current) => ({ ...current, secret }))}
			onSubmit={submit}
			onClear={() => {
				if (!editable || save.isPending || clear.isPending) return
				setFeedback(null)
				clear.mutate()
			}}
		/>
	)
}

/**
 * One server's static header-secret control: reads status (configured/headerName), sets or updates
 * the masked secret, and clears it. The secret value is never written into the form definition.
 */
export function McpHeaderSecretControl({
	orgId,
	agentId,
	serverName,
	disabled = false,
	editable = true,
	suggestedHeaderName,
}: {
	orgId: string
	agentId: string
	serverName: string
	disabled?: boolean
	editable?: boolean
	suggestedHeaderName?: string
}) {
	const query = useQuery(mcpHeaderSecretQuery(orgId, agentId, serverName))
	const active = editable && !disabled
	if (query.isPending) {
		return (
			<McpHeaderSecretControlView
				serverName={serverName}
				loading
				headerName=""
				secret=""
				editable={active}
				disabled={disabled}
			/>
		)
	}
	if (query.isError) {
		return (
			<McpHeaderSecretControlView
				serverName={serverName}
				failed={query}
				headerName=""
				secret=""
				editable={active}
				disabled={disabled}
			/>
		)
	}
	return (
		<McpHeaderSecretForm
			orgId={orgId}
			agentId={agentId}
			serverName={serverName}
			status={query.data}
			editable={active}
			suggestedHeaderName={suggestedHeaderName}
		/>
	)
}
