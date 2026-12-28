// Remote MCP servers: the saved list with each member's connection, and the form that adds one.
import type { AgentSettings as Settings } from '@hare/core'
import {
	type AgentDefinition,
	MCP_TRANSPORT_TYPES,
	mcpApprovalHint,
	type McpApprovalMode,
	type McpElicitationMode,
	type McpTransportType,
} from '@hare/definition'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { BookOpenIcon, PlusIcon, SearchIcon, Trash2Icon } from 'lucide-react'
import { Suspense, useEffect, useId, useState } from 'react'
import { McpConnection } from '@/components/mcp-connections'
import { McpHeaderSecretControl } from '@/components/mcp-header-secrets'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { SettingsSection } from '@/components/settings-groups'
import { problemMessage } from '@/lib/settings-groups'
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
import { callQuery, HareAgentProvider, useHareAgent } from '@/lib/hare-chat'
import {
	type McpCatalogEntry,
	type McpCatalogHeaderHint,
	mcpCatalogQuery,
	uniqueMcpServerName,
} from '@/lib/mcp-catalog'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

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

/** MCP connect timeout bounds and units, matching `settings-layout.ts` and the definition schema. */
export const MCP_CONNECT_TIMEOUT_FIELD = {
	label: 'Connect timeout (seconds)',
	hint: 'How long a turn waits for configured MCP servers to finish connecting before starting. 0–15 seconds (0–15,000 ms), default 5 seconds; 0 means do not wait.',
	min: 0,
	max: 15_000,
	step: 1_000,
	scale: 1_000,
} as const

const MCP_TRANSPORT_LABELS: Record<McpTransportType, string> = {
	auto: 'Auto',
	sse: 'SSE',
	'streamable-http': 'Streamable HTTP',
}

/** Transport choices offered in the MCP settings UI, in schema order. */
export const MCP_TRANSPORT_OPTIONS: ReadonlyArray<{
	value: McpTransportType
	label: string
}> = MCP_TRANSPORT_TYPES.map((value) => ({ value, label: MCP_TRANSPORT_LABELS[value] }))

export const MCP_TRANSPORT_HINT =
	'Auto negotiates Streamable HTTP and falls back to SSE. SSE or Streamable HTTP forces that transport.'

/** Form path of a saved MCP server's field, matching the definition schema. */
export function mcpServerFieldPath(index: number, field: 'transport' | 'approval' | 'elicitation') {
	return `mcp.servers[${index}].${field}` as const
}

/** Builds the definition entry pushed by the Add server form. */
export function newMcpServer(input: {
	name: string
	url: string
	transport: McpTransportType
	approval?: McpApprovalMode
}): McpServer {
	return {
		name: input.name,
		url: input.url,
		transport: input.transport,
		approval: input.approval ?? 'auto',
		elicitation: 'off',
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
			className="h-8 w-36 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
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
			className="h-8 w-36 rounded-lg border border-input bg-transparent px-2.5 py-1 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30"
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

/** The form's servers, each with this member's connection to it once saved. */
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
	return (
		<ItemGroup className="gap-2">
			{servers.map((server, i) => {
				const isSaved = saved.some(
					(s) => s.name === server.name && s.url === server.url && s.transport === server.transport,
				)
				const status = isSaved ? statuses.data?.find((s) => s.name === server.name) : undefined
				const approval = server.approval ?? 'auto'
				return (
					<div key={server.name} className="flex flex-col">
						<Item variant="outline" size="sm">
							<ItemContent className="min-w-0">
								<ItemTitle>{server.name}</ItemTitle>
								<ItemDescription className={status?.error ? 'line-clamp-none' : 'truncate'}>
									{status?.error ?? server.url}
								</ItemDescription>
								<ItemDescription className="text-xs">{mcpApprovalHint(approval)}</ItemDescription>
								<ItemDescription className="text-xs">
									{MCP_ELICITATION_HINT[server.elicitation ?? 'off']}
								</ItemDescription>
								{problems[i] && <FieldError>{problems[i]}</FieldError>}
							</ItemContent>
							<ItemActions className="w-full">
								<McpTransportSelectView
									value={server.transport ?? 'auto'}
									disabled={disabled}
									ariaLabel={`Transport for ${server.name}`}
									onChange={(transport) => onTransportChange(i, transport)}
								/>
								<Select
									disabled={disabled}
									value={approval}
									onValueChange={(value) => onApprovalChange(i, value as McpApprovalMode)}
								>
									<SelectTrigger className="w-28" aria-label={`Approval for ${server.name}`}>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="auto">Auto</SelectItem>
										<SelectItem value="always">Always</SelectItem>
										<SelectItem value="ask">Ask</SelectItem>
										<SelectItem value="never">Never</SelectItem>
									</SelectContent>
								</Select>
								<McpElicitationSelectView
									value={server.elicitation ?? 'off'}
									disabled={disabled}
									ariaLabel={`Prompts for ${server.name}`}
									onChange={(elicitation) => onElicitationChange(i, elicitation)}
								/>
								{!isSaved ? (
									<Badge variant="outline">Not saved</Badge>
								) : status ? (
									<McpConnection status={status} />
								) : statuses.isError ? (
									<Badge variant="destructive">Unavailable</Badge>
								) : (
									<Spinner />
								)}
								<Button
									type="button"
									variant="ghost"
									size="icon"
									disabled={disabled}
									aria-label={`Remove ${server.name}`}
									data-problem={!!problems[i] || undefined}
									onClick={() => onRemove(i)}
								>
									<Trash2Icon />
								</Button>
							</ItemActions>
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
	)
}

/** Name and URL for a new server; the URL's host is checked again on save. */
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
				<Input
					id={`${id}-name`}
					value={name}
					placeholder="github"
					autoCapitalize="none"
					autoCorrect="off"
					spellCheck={false}
					aria-invalid={!!nameProblem}
					onChange={(e) => setName(e.target.value)}
				/>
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

/** Presentational MCP catalog browser, exported so its markup can be tested without a query client. */
export function McpCatalogBrowserView({
	open,
	query,
	entries,
	configuredUrls,
	loading = false,
	degraded = false,
	error = null,
	disabled = false,
	onToggleOpen,
	onQueryChange,
	onAdd,
}: {
	open: boolean
	query: string
	entries: readonly McpCatalogEntry[]
	configuredUrls: ReadonlySet<string>
	loading?: boolean
	degraded?: boolean
	error?: string | null
	disabled?: boolean
	onToggleOpen: () => void
	onQueryChange: (next: string) => void
	onAdd: (entry: McpCatalogEntry) => void
}) {
	const id = useId()
	return (
		<FieldGroup className="gap-3 rounded-lg border border-border/70 bg-muted/20 p-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-col gap-0.5">
					<FieldTitle>Browse MCP catalog</FieldTitle>
					<FieldDescription>
						Free, direct remote MCP servers from the Official MCP Registry and curated defaults.
					</FieldDescription>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={disabled}
					onClick={onToggleOpen}
				>
					<BookOpenIcon />
					{open ? 'Hide catalog' : 'Browse catalog'}
				</Button>
			</div>

			{open && (
				<div className="flex flex-col gap-3">
					<Field>
						<FieldLabel htmlFor={`${id}-catalog-search`} className="sr-only">
							Search MCP catalog
						</FieldLabel>
						<div className="relative">
							<SearchIcon className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
							<Input
								id={`${id}-catalog-search`}
								value={query}
								placeholder="Search Official MCP Registry & curated servers..."
								className="pl-8"
								disabled={disabled}
								onChange={(e) => onQueryChange(e.target.value)}
							/>
						</div>
					</Field>

					{degraded && (
						<p className="text-xs text-muted-foreground">
							Official MCP Registry is currently unreachable; showing curated servers.
						</p>
					)}

					{error ? (
						<FieldError>{error}</FieldError>
					) : loading ? (
						<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
							<Spinner />
							<span>Loading catalog…</span>
						</div>
					) : entries.length === 0 ? (
						<p className="py-2 text-sm text-muted-foreground">
							No matching remote MCP servers found.
						</p>
					) : (
						<ItemGroup className="max-h-80 gap-2 overflow-y-auto pr-1">
							{entries.map((entry) => {
								const alreadyAdded = configuredUrls.has(entry.url)
								return (
									<Item key={`${entry.source}:${entry.id}`} variant="outline" size="sm">
										<ItemContent className="min-w-0">
											<ItemTitle className="flex flex-wrap items-center gap-1.5">
												<span>{entry.title}</span>
												<Badge variant={entry.source === 'curated' ? 'secondary' : 'outline'}>
													{entry.source === 'curated' ? 'Curated' : 'Registry'}
												</Badge>
												<Badge variant="outline">{MCP_TRANSPORT_LABELS[entry.transport]}</Badge>
											</ItemTitle>
											{entry.description && (
												<ItemDescription className="line-clamp-2">
													{entry.description}
												</ItemDescription>
											)}
											<ItemDescription className="truncate font-mono text-xs">
												{entry.url}
											</ItemDescription>
											{entry.headers.length > 0 && (
												<ItemDescription className="text-xs">
													Headers: {entry.headers.map((h) => h.name).join(', ')}
												</ItemDescription>
											)}
										</ItemContent>
										<ItemActions>
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={disabled || alreadyAdded}
												onClick={() => onAdd(entry)}
											>
												{alreadyAdded ? 'Added' : 'Add'}
											</Button>
										</ItemActions>
									</Item>
								)
							})}
						</ItemGroup>
					)}
				</div>
			)}
		</FieldGroup>
	)
}

function McpCatalogBrowser({
	servers,
	disabled,
	onAddFromCatalog,
}: {
	servers: McpServer[]
	disabled: boolean
	onAddFromCatalog: (entry: McpCatalogEntry) => void
}) {
	const [open, setOpen] = useState(false)
	const [query, setQuery] = useState('')
	const [debouncedQuery, setDebouncedQuery] = useState('')

	useEffect(() => {
		const timer = setTimeout(() => setDebouncedQuery(query), 250)
		return () => clearTimeout(timer)
	}, [query])

	const catalog = useQuery({
		...mcpCatalogQuery(debouncedQuery),
		enabled: open,
	})
	const configuredUrls = new Set(servers.map((s) => s.url))

	return (
		<McpCatalogBrowserView
			open={open}
			query={query}
			entries={catalog.data?.entries ?? []}
			configuredUrls={configuredUrls}
			loading={open && catalog.isPending}
			degraded={catalog.data?.degraded ?? false}
			error={catalog.isError ? catalog.error.message : null}
			disabled={disabled}
			onToggleOpen={() => setOpen((prev) => !prev)}
			onQueryChange={setQuery}
			onAdd={onAddFromCatalog}
		/>
	)
}
