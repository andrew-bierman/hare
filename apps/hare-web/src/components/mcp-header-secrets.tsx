// Per-server static HTTP header secret control for the MCP tab. The secret value only ever lives in
// local input state and the PUT request body; the API never returns it, it is never written into
// AgentDefinitionV1, and status/header fields render only the configured metadata.
import { CheckIcon, TriangleAlertIcon } from 'lucide-react'
import { useId } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'

export interface McpHeaderSecretStatus {
	configured: boolean
	headerName: string | null
	updatedAt?: string | null
}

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
): McpHeaderSecretFormState {
	return { headerName: status?.configured ? (status.headerName ?? '') : '', secret: '' }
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
	loadError?: string | null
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
	loadError,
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

			{loadError ? (
				<Alert variant="destructive">
					<TriangleAlertIcon />
					<AlertTitle>Could not load static HTTP header secret</AlertTitle>
					<AlertDescription>{loadError}</AlertDescription>
				</Alert>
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
							spellCheck={false}
							disabled={locked}
							aria-invalid={!!visibleProblems.headerName}
							onChange={(e) => onHeaderNameChange?.(e.target.value)}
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
							placeholder={configured ? 'Enter a new secret to replace it' : 'Enter the secret value'}
							autoComplete="new-password"
							spellCheck={false}
							disabled={locked}
							aria-invalid={!!visibleProblems.secret}
							onChange={(e) => onSecretChange?.(e.target.value)}
							onKeyDown={(e) => {
								if (e.key !== 'Enter') return
								e.preventDefault()
								onSubmit?.()
							}}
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
							<Button
								type="button"
								variant="destructive"
								disabled={locked}
								onClick={() => onClear?.()}
							>
								{clearing && <Spinner />}
								Clear secret
							</Button>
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
