// Remote MCP servers: fleet health summary, labeled server policy cards, catalog browser, and custom server form.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition, McpTransportType } from '@hare/definition'
import { useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { PlusIcon, SparklesIcon } from 'lucide-react'
import { Suspense, useId, useMemo, useState } from 'react'
import { SectionErrorBoundary } from '@/components/route-fallbacks'
import { SettingsSection } from '@/components/settings-groups'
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
import { Skeleton } from '@/components/ui/skeleton'
import { mcpConnectTimeoutEffective } from '@/lib/format'
import { HareAgentProvider } from '@/lib/hare-chat'
import { type McpCatalogHeaderHint, uniqueMcpServerName } from '@/lib/mcp-catalog'
import { suggestMcpServerNameFromUrl } from '@/lib/mcp-management'
import {
	MCP_CONNECT_TIMEOUT_FIELD,
	MCP_TRANSPORT_HINT,
	mcpServerFieldPath,
	newMcpServer,
} from '@/lib/mcp-section'
import { problemMessage } from '@/lib/settings-groups'
import { McpCatalogBrowser, McpCatalogBrowserView } from './mcp-catalog-browser'
import {
	MAX_MCP_SERVERS,
	McpElicitationSelectView,
	McpFleetSummaryBar,
	McpServerList,
	McpTransportSelectView,
} from './mcp-server-list'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export {
	McpCatalogBrowserView,
	McpElicitationSelectView,
	McpFleetSummaryBar,
	McpTransportSelectView,
}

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

const MCP_NAME = /^[a-z][a-z0-9-]{0,31}$/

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
