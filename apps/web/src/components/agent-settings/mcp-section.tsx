// Remote MCP servers: fleet health summary, labeled server policy cards with live connections, catalog browser, and custom server form.
import type { AgentSettings as Settings } from '@hare/core'
import {
	type AgentDefinition,
	mcpApprovalHint,
	type McpApprovalMode,
	type McpElicitationMode,
	type McpServerStatus,
	type McpTransportType,
} from '@hare/definition'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { CheckIcon, CopyIcon, PlusIcon, SparklesIcon, Trash2Icon } from 'lucide-react'
import { Suspense, useId, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { McpConnection } from '@/components/mcp-connections'
import { McpHeaderSecretControl } from '@/components/mcp-header-secrets'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { SettingsSection } from '@/components/settings-groups'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemGroup,
	ItemTitle,
} from '@/components/ui/item'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { mcpConnectTimeoutEffective } from '@/lib/format'
import { HareAgentProvider, useHareAgent } from '@/lib/hare-chat'
import { callQuery } from '@/lib/hare-chat-helpers'
import { type McpCatalogHeaderHint, uniqueMcpServerName } from '@/lib/mcp-catalog'
import {
	type McpFleetSummary,
	suggestMcpServerNameFromUrl,
	summarizeMcpFleet,
} from '@/lib/mcp-management'
import {
	MCP_CONNECT_TIMEOUT_FIELD,
	MCP_TRANSPORT_HINT,
	MCP_TRANSPORT_OPTIONS,
	mcpServerFieldPath,
	newMcpServer,
} from '@/lib/mcp-section'
import { problemMessage } from '@/lib/settings-groups'
import { cn } from '@/lib/utils'
import { McpCatalogBrowser, McpCatalogBrowserView } from './mcp-catalog-browser'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export { McpCatalogBrowserView }

export function McpSection({
	form,
	disabled,
	agent,
	definition,
	userId,
	orgId,
	canEdit,
	advancedGroup,
}: {
	form: SettingsForm
	disabled: boolean
	agent: Settings['agent']
	definition: AgentDefinition
	userId: string
	orgId: string
	canEdit: boolean
	advancedGroup: RenderAdvancedGroup
}) {
	const queryClient = useQueryClient()
	const [suggestedHeaders, setSuggestedHeaders] = useState<
		Record<string, readonly McpCatalogHeaderHint[]>
	>({})
	return (
		<SettingsSection
			title="MCP servers"
			description="Tools from remote servers. Each member signs in for themselves where a server asks. Changes apply once saved."
			disabled={disabled}
			footer={advancedGroup({
				group: 'mcp',
				children: (
					<>
						<form.AppField name="mcp.connectTimeoutMs">
							{(f) => <f.NumberField {...MCP_CONNECT_TIMEOUT_FIELD} />}
						</form.AppField>
						<form.Subscribe selector={(s) => s.values.mcp.connectTimeoutMs}>
							{(ms) => (
								<FieldDescription className="font-medium text-foreground/80">
									{mcpConnectTimeoutEffective(ms)}
								</FieldDescription>
							)}
						</form.Subscribe>
					</>
				),
			})}
		>
			<form.Field name="mcp.servers" mode="array">
				{(field) => (
					<FieldGroup>
						{field.state.value.length > 0 && (
							<SectionErrorBoundary
								title="Could not load MCP server status"
								onReset={() =>
									void queryClient.invalidateQueries({ queryKey: ['connect-token', agent.id] })
								}
							>
								<ClientOnly fallback={<Skeleton className="h-16 w-full" />}>
									<Suspense fallback={<Skeleton className="h-16 w-full" />}>
										<HareAgentProvider agentId={agent.id} userId={userId}>
											<form.Subscribe
												selector={(s) =>
													s.values.mcp.servers.map((_, i) =>
														problemMessage({ fieldMeta: s.fieldMeta, name: `mcp.servers[${i}]` }),
													)
												}
											>
												{(problems) => (
													<McpServerList
														problems={problems}
														orgId={orgId}
														agentId={agent.id}
														canEdit={canEdit}
														servers={field.state.value}
														saved={definition.mcp.servers}
														suggestedHeaders={suggestedHeaders}
														disabled={disabled}
														onApprovalChange={(i, approval) =>
															form.setFieldValue(mcpServerFieldPath(i, 'approval'), approval)
														}
														onElicitationChange={(i, elicitation) =>
															form.setFieldValue(mcpServerFieldPath(i, 'elicitation'), elicitation)
														}
														onTransportChange={(i, transport) =>
															form.setFieldValue(mcpServerFieldPath(i, 'transport'), transport)
														}
														onRemove={(i) => field.removeValue(i)}
													/>
												)}
											</form.Subscribe>
										</HareAgentProvider>
									</Suspense>
								</ClientOnly>
							</SectionErrorBoundary>
						)}
						{field.state.value.length < MAX_MCP_SERVERS && (
							<>
								<McpCatalogBrowser
									servers={field.state.value}
									disabled={disabled}
									onAddFromCatalog={(entry) => {
										const taken = field.state.value.map((s) => s.name)
										const name = uniqueMcpServerName(entry.name, taken)
										field.pushValue(
											newMcpServer({
												name,
												url: entry.url,
												transport: entry.transport,
											}),
										)
										if (entry.headers.length > 0) {
											setSuggestedHeaders((prev) => ({ ...prev, [name]: entry.headers }))
										}
									}}
								/>
								<AddMcpServer
									taken={field.state.value.map((s) => s.name)}
									disabled={disabled}
									onAdd={(server) => field.pushValue(server)}
								/>
							</>
						)}
					</FieldGroup>
				)}
			</form.Field>
		</SettingsSection>
	)
}

type McpServer = AgentDefinition['mcp']['servers'][number]

const MAX_MCP_SERVERS = 10
const MCP_NAME = /^[a-z][a-z0-9-]{0,31}$/

/** Live health summary bar for an agent's configured MCP servers, exported for SSR/unit testing. */
export function McpFleetSummaryBar({
	summary,
	loading = false,
	maxServers = MAX_MCP_SERVERS,
}: {
	summary: McpFleetSummary
	loading?: boolean
	maxServers?: number
}) {
	if (summary.total === 0) return null
	return (
		<div
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs"
			data-mcp-fleet-summary
		>
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="font-medium text-foreground tabular-nums">
					{summary.total} / {maxServers} servers
				</span>
				{loading ? (
					<Badge variant="outline" className="gap-1">
						<Spinner className="size-3" />
						Checking status
					</Badge>
				) : (
					<>
						{summary.saved > 0 && (
							<Badge
								variant="secondary"
								className="gap-1.5 tabular-nums"
								data-mcp-fleet-connected={summary.connected}
							>
								<span
									className={cn(
										'size-1.5 rounded-full',
										summary.connected === summary.saved
											? 'bg-emerald-500'
											: summary.connected > 0
												? 'bg-amber-500'
												: 'bg-muted-foreground/60',
									)}
									aria-hidden="true"
								/>
								{summary.connected}/{summary.saved} connected
							</Badge>
						)}
						{summary.totalTools > 0 && (
							<Badge variant="outline" className="tabular-nums">
								{summary.totalTools} {summary.totalTools === 1 ? 'tool' : 'tools'}
							</Badge>
						)}
						{summary.needsAuth > 0 && (
							<Badge
								variant="outline"
								className="border-amber-500/50 text-amber-700 tabular-nums dark:text-amber-300"
							>
								{summary.needsAuth} needs sign-in
							</Badge>
						)}
						{summary.failed > 0 && (
							<Badge variant="destructive" className="tabular-nums">
								{summary.failed} failed
							</Badge>
						)}
						{summary.connecting > 0 && (
							<Badge variant="outline" className="tabular-nums">
								{summary.connecting} connecting
							</Badge>
						)}
					</>
				)}
				{summary.unsaved > 0 && (
					<Badge variant="outline" className="tabular-nums">
						{summary.unsaved} unsaved
					</Badge>
				)}
			</div>
		</div>
	)
}

function serverStatusDotClass(isSaved: boolean, status?: McpServerStatus): string {
	if (!isSaved) return 'bg-muted-foreground/50'
	if (!status) return 'bg-muted-foreground/40'
	switch (status.state) {
		case 'ready':
		case 'connected':
			return 'bg-emerald-500'
		case 'authenticating':
			return 'bg-amber-500'
		case 'failed':
		case 'rejected':
			return 'bg-destructive'
		default:
			return 'bg-sky-500 animate-pulse'
	}
}

/** Presentational transport picker, exported so its rendered markup can be tested without a form. */
export function McpTransportSelectView({
	id,
	value,
	disabled = false,
	ariaLabel,
	onChange,
}: {
	id?: string
	value: McpTransportType
	disabled?: boolean
	ariaLabel?: string
	onChange?: (next: McpTransportType) => void
}) {
	return (
		<select
			id={id}
			aria-label={ariaLabel}
			className="h-8 w-full min-w-32 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
			value={value}
			disabled={disabled}
			onChange={(e) => onChange?.(e.target.value as McpTransportType)}
		>
			{MCP_TRANSPORT_OPTIONS.map((option) => (
				<option key={option.value} value={option.value}>
					{option.label}
				</option>
			))}
		</select>
	)
}

const MCP_ELICITATION_HINT: Record<McpElicitationMode, string> = {
	off: 'No prompts: the server cannot ask you anything in chat.',
	form: 'May ask you to fill in a form in chat.',
	url: 'May ask you in chat to open a web page.',
	all: 'May ask you in chat to fill in a form or open a web page.',
}

/** Which prompts a server may show in chat, exported so its markup can be tested without a form. */
export function McpElicitationSelectView({
	value,
	disabled = false,
	ariaLabel,
	onChange,
}: {
	value: McpElicitationMode
	disabled?: boolean
	ariaLabel: string
	onChange?: (next: McpElicitationMode) => void
}) {
	return (
		<select
			aria-label={ariaLabel}
			className="h-8 w-full min-w-32 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
			value={value}
			disabled={disabled}
			onChange={(e) => onChange?.(e.target.value as McpElicitationMode)}
		>
			<option value="off">No prompts</option>
			<option value="form">Forms</option>
			<option value="url">Links</option>
			<option value="all">Both</option>
		</select>
	)
}

/** The form's servers, each with fleet diagnostics, labeled policy controls, and live connection actions. */
function McpServerList({
	orgId,
	agentId,
	canEdit,
	servers,
	saved,
	suggestedHeaders,
	problems,
	disabled,
	onApprovalChange,
	onElicitationChange,
	onTransportChange,
	onRemove,
}: {
	orgId: string
	agentId: string
	canEdit: boolean
	servers: McpServer[]
	saved: McpServer[]
	suggestedHeaders: Readonly<Record<string, readonly McpCatalogHeaderHint[]>>
	/** Each server's validation message, by position. */
	problems: ReadonlyArray<string | null>
	disabled: boolean
	onApprovalChange: (index: number, approval: McpApprovalMode) => void
	onElicitationChange: (index: number, elicitation: McpElicitationMode) => void
	onTransportChange: (index: number, transport: McpTransportType) => void
	onRemove: (index: number) => void
}) {
	const hare = useHareAgent()
	const statuses = useQuery(callQuery(hare, 'getMcpStatus'))
	const [copiedUrlFor, setCopiedUrlFor] = useState<string | null>(null)
	const summary = useMemo(
		() => summarizeMcpFleet({ servers, saved, statuses: statuses.data }),
		[servers, saved, statuses.data],
	)

	const copyServerUrl = (server: McpServer) => {
		void navigator.clipboard
			.writeText(server.url)
			.then(() => {
				setCopiedUrlFor(server.name)
				setTimeout(() => setCopiedUrlFor((cur) => (cur === server.name ? null : cur)), 1500)
			})
			.catch(() => {
				toast.error('Could not copy server URL.')
			})
	}

	return (
		<div className="flex flex-col gap-3">
			<McpFleetSummaryBar summary={summary} loading={statuses.isPending && summary.saved > 0} />
			<ItemGroup className="gap-3">
				{servers.map((server, i) => {
					const isSaved = saved.some(
						(s) =>
							s.name === server.name && s.url === server.url && s.transport === server.transport,
					)
					const status = isSaved ? statuses.data?.find((s) => s.name === server.name) : undefined
					const approval = server.approval ?? 'auto'
					const elicitation = server.elicitation ?? 'off'
					return (
						<div key={server.name} className="flex flex-col">
							<Item variant="outline" size="sm" className="flex-col items-stretch gap-3">
								<div className="flex flex-wrap items-start justify-between gap-2">
									<ItemContent className="min-w-0 flex-1">
										<ItemTitle className="flex flex-wrap items-center gap-2">
											<span
												className={cn(
													'size-2 shrink-0 rounded-full',
													serverStatusDotClass(isSaved, status),
												)}
												aria-hidden="true"
											/>
											<span className="font-mono text-sm">{server.name}</span>
											{!isSaved && <Badge variant="outline">Not saved</Badge>}
										</ItemTitle>
										<div className="flex items-center gap-1">
											<ItemDescription
												className={
													status?.error
														? 'line-clamp-none text-destructive'
														: 'truncate font-mono text-xs'
												}
											>
												{status?.error ?? server.url}
											</ItemDescription>
											<Button
												type="button"
												variant="ghost"
												size="icon-xs"
												className="shrink-0"
												aria-label={`Copy URL for ${server.name}`}
												onClick={() => copyServerUrl(server)}
											>
												{copiedUrlFor === server.name ? (
													<CheckIcon className="size-3" />
												) : (
													<CopyIcon className="size-3" />
												)}
											</Button>
										</div>
										{problems[i] && <FieldError>{problems[i]}</FieldError>}
									</ItemContent>
									<ItemActions className="shrink-0">
										{isSaved ? (
											status ? (
												<McpConnection status={status} />
											) : statuses.isError ? (
												<Badge variant="destructive">Unavailable</Badge>
											) : (
												<Spinner />
											)
										) : null}
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											disabled={disabled}
											aria-label={`Remove ${server.name}`}
											data-problem={!!problems[i] || undefined}
											onClick={() => onRemove(i)}
										>
											<Trash2Icon className="size-4" />
										</Button>
									</ItemActions>
								</div>

								<div className="grid gap-2.5 border-t pt-2.5 sm:grid-cols-3">
									<div className="flex flex-col gap-1">
										<span className="text-[11px] font-medium text-muted-foreground">Transport</span>
										<McpTransportSelectView
											value={server.transport ?? 'auto'}
											disabled={disabled}
											ariaLabel={`Transport for ${server.name}`}
											onChange={(transport) => onTransportChange(i, transport)}
										/>
									</div>
									<div className="flex flex-col gap-1">
										<span className="text-[11px] font-medium text-muted-foreground">
											Tool approval
										</span>
										<Select
											disabled={disabled}
											value={approval}
											onValueChange={(value) => onApprovalChange(i, value as McpApprovalMode)}
										>
											<SelectTrigger
												className="h-8 w-full"
												aria-label={`Approval for ${server.name}`}
											>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectItem value="auto">Auto</SelectItem>
												<SelectItem value="always">Always</SelectItem>
												<SelectItem value="ask">Ask</SelectItem>
												<SelectItem value="never">Never</SelectItem>
											</SelectContent>
										</Select>
										<span className="text-[11px] text-muted-foreground">
											{mcpApprovalHint(approval)}
										</span>
									</div>
									<div className="flex flex-col gap-1">
										<span className="text-[11px] font-medium text-muted-foreground">
											Chat prompts
										</span>
										<McpElicitationSelectView
											value={elicitation}
											disabled={disabled}
											ariaLabel={`Prompts for ${server.name}`}
											onChange={(nextElicitation) => onElicitationChange(i, nextElicitation)}
										/>
										<span className="text-[11px] text-muted-foreground">
											{MCP_ELICITATION_HINT[elicitation]}
										</span>
									</div>
								</div>
							</Item>
							{isSaved ? (
								<McpHeaderSecretControl
									orgId={orgId}
									agentId={agentId}
									serverName={server.name}
									editable={canEdit}
									disabled={disabled}
									suggestedHeaderName={suggestedHeaders[server.name]?.[0]?.name}
								/>
							) : (
								<p className="mt-2 text-xs text-muted-foreground">
									{suggestedHeaders[server.name]?.length
										? `Save this server to configure its static HTTP header secret (${suggestedHeaders[server.name].map((h) => h.name).join(', ')}).`
										: 'Save this server to configure a static HTTP header secret.'}
								</p>
							)}
						</div>
					)
				})}
			</ItemGroup>
		</div>
	)
}

/** Name and URL for a new server; offers a one-click slug suggestion derived from the HTTPS URL. */
export function AddMcpServer({
	taken,
	disabled,
	onAdd,
}: {
	taken: string[]
	disabled: boolean
	onAdd: (server: McpServer) => void
}) {
	const id = useId()
	const [name, setName] = useState('')
	const [url, setUrl] = useState('')
	const [transport, setTransport] = useState<McpTransportType>('auto')
	const nameProblem =
		name && !MCP_NAME.test(name)
			? 'Lowercase letters, digits and dashes, starting with a letter.'
			: taken.includes(name)
				? 'Another server has this name.'
				: null
	const urlProblem = url && !/^https:\/\/[^/\s]+/.test(url) ? 'Use an https URL.' : null
	const suggestedSlug = useMemo(
		() => (!name && !urlProblem ? suggestMcpServerNameFromUrl(url, taken) : null),
		[name, url, urlProblem, taken],
	)
	const ready = name && url && !nameProblem && !urlProblem
	const add = () => {
		if (!ready) return
		onAdd(newMcpServer({ name, url, transport }))
		setName('')
		setUrl('')
		setTransport('auto')
	}
	return (
		<FieldGroup className="gap-3">
			<FieldTitle>Add a server</FieldTitle>
			<Field data-invalid={!!nameProblem}>
				<FieldLabel htmlFor={`${id}-name`}>Name</FieldLabel>
				<div className="flex flex-wrap items-center gap-2">
					<Input
						id={`${id}-name`}
						className="min-w-0 flex-1"
						value={name}
						placeholder="github"
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
						aria-invalid={!!nameProblem}
						onChange={(e) => setName(e.target.value)}
					/>
					{suggestedSlug && (
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={disabled}
							onClick={() => setName(suggestedSlug)}
						>
							<SparklesIcon className="mr-1 size-3.5" />
							Use &ldquo;{suggestedSlug}&rdquo;
						</Button>
					)}
				</div>
				{nameProblem && <FieldError>{nameProblem}</FieldError>}
			</Field>
			<Field data-invalid={!!urlProblem}>
				<FieldLabel htmlFor={`${id}-url`}>URL</FieldLabel>
				<Input
					id={`${id}-url`}
					type="url"
					value={url}
					placeholder="https://mcp.example.com/mcp"
					aria-invalid={!!urlProblem}
					onChange={(e) => setUrl(e.target.value)}
					onKeyDown={(e) => {
						if (e.key !== 'Enter') return
						e.preventDefault()
						add()
					}}
				/>
				{urlProblem && <FieldError>{urlProblem}</FieldError>}
			</Field>
			<Field>
				<FieldLabel htmlFor={`${id}-transport`}>Transport</FieldLabel>
				<McpTransportSelectView
					id={`${id}-transport`}
					value={transport}
					disabled={disabled}
					onChange={setTransport}
				/>
				<FieldDescription>{MCP_TRANSPORT_HINT}</FieldDescription>
			</Field>
			<Field orientation="horizontal">
				<Button type="button" variant="outline" disabled={disabled || !ready} onClick={add}>
					<PlusIcon />
					Add server
				</Button>
			</Field>
		</FieldGroup>
	)
}
