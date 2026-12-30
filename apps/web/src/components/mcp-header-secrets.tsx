// Per-server static HTTP header secret control for the MCP servers section. The secret value only ever lives in
// local input state and the PUT request body; the API never returns it, it is never written into
// AgentDefinitionV1, and status/header fields render only the configured metadata.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckIcon, CopyIcon, TriangleAlertIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { type FailedQuery, LoadError } from '@/components/load-error'
import { McpHeaderSecretFields } from '@/components/mcp-header-secret-fields'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { FieldDescription } from '@/components/ui/field'
import { Spinner } from '@/components/ui/spinner'
import {
	afterMcpSecretSaved,
	deleteMcpHeaderSecret,
	headerSecretProblems,
	initialMcpHeaderSecretForm,
	MCP_HEADER_SECRET_HINT,
	MCP_HEADER_SECRET_TITLE,
	type McpHeaderSecretFeedback,
	type McpHeaderSecretFormState,
	type McpHeaderSecretStatus,
	mcpHeaderSecretQuery,
	putMcpHeaderSecret,
	redactHeaderSecret,
} from '@/lib/mcp-header-secrets'
import { formatSecretUpdatedDate } from '@/lib/mcp-secret-ux'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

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

function McpHeaderSecretHeader({
	loading,
	status,
	configured,
	shownHeaderName,
}: {
	loading: boolean
	status?: McpHeaderSecretStatus | null
	configured: boolean
	shownHeaderName: string | null | undefined
}) {
	const { copied, copy } = useCopyFeedback()
	const updatedDate = configured ? formatSecretUpdatedDate(status?.updatedAt) : null
	return (
		<div className="flex flex-wrap items-center gap-2" aria-live="polite">
			<span className="font-medium text-sm">{MCP_HEADER_SECRET_TITLE}</span>
			{loading ? (
				<Spinner />
			) : status ? (
				<Badge variant={configured ? 'secondary' : 'outline'}>
					{configured ? 'Configured' : 'Not configured'}
				</Badge>
			) : null}
			{shownHeaderName && (
				<span className="inline-flex items-center gap-1">
					<span
						className="font-mono text-muted-foreground text-xs"
						data-mcp-header-secret-header-name
					>
						{shownHeaderName}
					</span>
					<Button
						type="button"
						size="xs"
						variant="ghost"
						className="h-5 px-1 text-[11px] text-muted-foreground"
						aria-label={`Copy header name ${shownHeaderName}`}
						onClick={() => void copy(shownHeaderName)}
					>
						{copied ? <CheckIcon className="size-3" /> : <CopyIcon className="size-3" />}
					</Button>
				</span>
			)}
			{updatedDate && (
				<span className="text-[11px] text-muted-foreground tabular-nums">
					Updated {updatedDate}
				</span>
			)}
		</div>
	)
}

function McpHeaderSecretFeedbackBanner({ feedback }: { feedback: McpHeaderSecretFeedback | null }) {
	if (!feedback) return null
	const isError = feedback.kind === 'error'
	return (
		<Alert
			role={isError ? 'alert' : 'status'}
			variant={isError ? 'destructive' : undefined}
			data-mcp-header-secret-feedback={feedback.kind}
		>
			{isError ? <TriangleAlertIcon /> : <CheckIcon />}
			<AlertDescription>{feedback.message}</AlertDescription>
		</Alert>
	)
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
	feedback = null,
}: McpHeaderSecretControlViewProps) {
	const id = useId()
	const locked = disabled || !editable || saving || clearing
	const configured = Boolean(status?.configured)
	const shownHeaderName = configured ? status?.headerName : null
	const visibleProblems = showProblems
		? headerSecretProblems({ headerName, secret })
		: { headerName: null, secret: null }
	// The control sits inside the agent settings form, where Enter would otherwise save the agent.
	const submitOnEnter = (e: React.KeyboardEvent) => {
		if (e.key !== 'Enter') return
		e.preventDefault()
		onSubmit?.()
	}

	return (
		<div
			className="mt-2 flex flex-col gap-3 rounded-lg border border-border/70 bg-muted/20 p-3"
			data-mcp-header-secret-for={serverName}
		>
			<McpHeaderSecretHeader
				loading={loading}
				status={status}
				configured={configured}
				shownHeaderName={shownHeaderName}
			/>
			<FieldDescription>{MCP_HEADER_SECRET_HINT}</FieldDescription>

			{failed ? (
				<LoadError title="Could not load static HTTP header secret" query={failed} />
			) : loading ? (
				<p className="text-muted-foreground text-sm">Loading static HTTP header secret…</p>
			) : (
				<McpHeaderSecretFields
					id={id}
					serverName={serverName}
					headerName={headerName}
					secret={secret}
					configured={configured}
					shownHeaderName={shownHeaderName}
					locked={locked}
					saving={saving}
					clearing={clearing}
					visibleProblems={visibleProblems}
					onHeaderNameChange={onHeaderNameChange}
					onSecretChange={onSecretChange}
					onSubmit={onSubmit}
					onClear={onClear}
					submitOnEnter={submitOnEnter}
				/>
			)}

			<McpHeaderSecretFeedbackBanner feedback={feedback} />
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
