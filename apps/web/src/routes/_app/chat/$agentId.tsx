import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import { useQuery } from '@tanstack/react-query'
import { ClientOnly, createFileRoute, type ErrorComponentProps, Link } from '@tanstack/react-router'
import {
	PauseIcon,
	PlayIcon,
	SlidersHorizontalIcon,
	TriangleAlertIcon,
	WorkflowIcon,
} from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
const loadAgentConfigurePane = () =>
	import('@/components/agent-configure-pane').then((m) => ({ default: m.AgentConfigurePane }))
const AgentConfigurePane = lazy(loadAgentConfigurePane)
import { Persona, type PersonaState } from '@/components/ai-elements/persona'
import { Chat } from '@/components/chat'
import { ChatContextTrigger } from '@/components/chat-context-sheet'
import { StaleUpdateFallback } from '@/components/route-fallbacks'
import { SiteHeader } from '@/components/site-header'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from '@/components/ui/empty'
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from '@/components/ui/resizable'
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CallStatusBar, useVoiceCall, VoiceCall } from '@/components/voice-call'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSetAgentPaused } from '@/lib/agent-pause'
import { agentsQuery } from '@/lib/agent-queries'
import { useAgentsLive } from '@/lib/db'
import { agentDefinitionQuery } from '@/lib/agent-settings'
import { isStaleDeployError } from '@/lib/app-version'
import type { ConnectionStatus } from '@/lib/chat-view'
import { HareAgentProvider, useConnectionStatus } from '@/lib/hare-chat'
import { isCallLive, voiceStatusToPersonaState } from '@/lib/voice-call'

// Not under /agents/: hare-web passes that prefix to hare-agents (src/server.ts).
export const Route = createFileRoute('/_app/chat/$agentId')({
	validateSearch: (search: Record<string, unknown>): { setup?: 1 } => ({
		setup: search.setup === 1 || search.setup === '1' || search.setup === true ? 1 : undefined,
	}),
	component: AgentChatPage,
	errorComponent: ChatError,
})

function useAgentInfo() {
	const { agentId } = Route.useParams()
	const { session } = Route.useRouteContext()
	const orgId = session.session.activeOrganizationId ?? ''
	const { data, isLoading, failureCount, errorUpdateCount } = useQuery(agentsQuery(orgId))
	const liveAgents = useAgentsLive(orgId)
	const agent = (liveAgents.data ?? data?.agents)?.find((a) => a.id === agentId)
	return {
		name: agent?.name ?? 'Agent',
		timezone: agent?.timezone,
		// A paused agent refuses the connection, so the chat waits for this one answer before it asks for one.
		// A later refetch must not take an open chat away: it starts again with no failures, but keeps its error count.
		checking: isLoading && failureCount === 0 && errorUpdateCount === 0,
		paused: agent?.status === 'suspended',
		canManage: data ? AGENT_ADMIN_ROLES.includes(data.role) : false,
	}
}

function isEditableTarget(target: EventTarget | null): boolean {
	if (!(target instanceof HTMLElement)) return false
	if (target.isContentEditable) return true
	const tag = target.tagName
	return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function AgentChatPage() {
	const { agentId } = Route.useParams()
	const search = Route.useSearch()
	const { session } = Route.useRouteContext()
	const { name, timezone, checking, paused, canManage } = useAgentInfo()
	const isMobile = useIsMobile()
	// A just-created agent (?setup=1) shows configure and chat together for that visit. Every other
	// time the chat has the whole screen and configuration opens in a sheet.
	const settingUp = search.setup === 1
	const [configureOpen, setConfigureOpen] = useState(false)
	const [mobileTab, setMobileTab] = useState<'chat' | 'configure'>(settingUp ? 'configure' : 'chat')
	const configureRef = useRef<HTMLButtonElement>(null)
	const chatContainerRef = useRef<HTMLDivElement>(null)
	const focusChat = useCallback(() => {
		chatContainerRef.current?.querySelector('textarea')?.focus()
	}, [])
	const handleSetupComplete = useCallback(() => {
		if (isMobile) {
			setMobileTab('chat')
			requestAnimationFrame(focusChat)
			return
		}
		focusChat()
	}, [isMobile, focusChat])

	useEffect(() => {
		if (paused || checking) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return
			if (!settingUp && (event.metaKey || event.ctrlKey) && event.key === '.') {
				event.preventDefault()
				setConfigureOpen((open) => !open)
				return
			}
			if (
				event.key === '/' &&
				!event.metaKey &&
				!event.ctrlKey &&
				!event.altKey &&
				!isEditableTarget(event.target)
			) {
				event.preventDefault()
				focusChat()
			}
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [paused, checking, settingUp, focusChat])
	const loading = <Spinner className="m-auto" />
	const configurePane = (
		<Suspense fallback={<div className="flex flex-1 p-6">{loading}</div>}>
			<AgentConfigurePane
				agentId={agentId}
				userId={session.user.id}
				showSetup={settingUp}
				onSetupComplete={handleSetupComplete}
			/>
		</Suspense>
	)
	const chatPane = (
		<div ref={chatContainerRef} className="flex h-full min-h-0 flex-col">
			<Chat
				orgId={session.session.activeOrganizationId ?? ''}
				agentName={name}
				agentTimezone={timezone}
				userId={session.user.id}
			/>
		</div>
	)
	if (paused)
		return (
			<PausedAgent
				orgId={session.session.activeOrganizationId ?? ''}
				agentId={agentId}
				name={name}
				canManage={canManage}
			/>
		)
	if (checking)
		return (
			<SiteHeader title={name} leading={<Persona state="thinking" className="size-6 shrink-0" />}>
				{loading}
			</SiteHeader>
		)
	return (
		// The chat fills the inset and scrolls inside it (the inset variant has a 0.5rem margin from md up).
		<div className="flex h-svh flex-col md:h-[calc(100svh-1rem)]">
			<ClientOnly
				fallback={
					<SiteHeader
						title={name}
						leading={<Persona state="thinking" className="size-6 shrink-0" />}
					>
						{loading}
					</SiteHeader>
				}
			>
				{/* The connect token is fetched before the socket opens; first-load errors reach errorComponent. */}
				<HareAgentProvider
					key={agentId}
					agentId={agentId}
					userId={session.user.id}
					fallback={
						<SiteHeader
							title={name}
							leading={<Persona state="thinking" className="size-6 shrink-0" />}
						>
							{loading}
						</SiteHeader>
					}
				>
					<SiteHeader title={name} leading={<AgentHeaderPersona agentId={agentId} />}>
						<VoiceCall agentId={agentId} userId={session.user.id} agentName={name} />
						<ConnectionBadge />
						<ChatContextTrigger
							orgId={session.session.activeOrganizationId ?? ''}
							agentId={agentId}
							userId={session.user.id}
							agentName={name}
						/>
						<WorkflowsLink agentId={agentId} orgId={session.session.activeOrganizationId ?? ''} />
						{settingUp ? null : (
							<Button
								ref={configureRef}
								variant="outline"
								size="sm"
								className="max-sm:size-8 max-sm:px-0"
								title="Configure (⌘.)"
								aria-keyshortcuts="Meta+Period Control+Period"
								onMouseEnter={() => void loadAgentConfigurePane()}
								onFocus={() => void loadAgentConfigurePane()}
								onClick={() => setConfigureOpen(true)}
							>
								<SlidersHorizontalIcon />
								<span className="sr-only sm:not-sr-only">Configure</span>
							</Button>
						)}
					</SiteHeader>
					<CallStatusBar agentId={agentId} agentName={name} />
					{!settingUp ? (
						<>
							{chatPane}
							<Sheet open={configureOpen} onOpenChange={setConfigureOpen}>
								<SheetContent
									className="w-full gap-0 sm:max-w-xl"
									onCloseAutoFocus={(event) => {
										event.preventDefault()
										configureRef.current?.focus()
									}}
								>
									<SheetHeader className="border-b">
										<SheetTitle>Configure {name}</SheetTitle>
										<SheetDescription>
											Changes apply to the next message.{' '}
											<Link
												to="/settings/$agentId"
												params={{ agentId }}
												className="underline underline-offset-4"
											>
												All settings
											</Link>
										</SheetDescription>
									</SheetHeader>
									<div className="min-h-0 flex-1">{configurePane}</div>
								</SheetContent>
							</Sheet>
						</>
					) : isMobile ? (
						<Tabs
							value={mobileTab}
							onValueChange={(value) => setMobileTab(value as 'chat' | 'configure')}
							className="flex min-h-0 flex-1 flex-col gap-0"
						>
							<div className="shrink-0 border-b px-4 py-2">
								<TabsList className="w-full">
									<TabsTrigger value="chat">Chat</TabsTrigger>
									<TabsTrigger value="configure">Configure</TabsTrigger>
								</TabsList>
							</div>
							<TabsContent
								value="chat"
								forceMount
								className="min-h-0 flex-1 data-[state=inactive]:hidden"
							>
								{chatPane}
							</TabsContent>
							<TabsContent
								value="configure"
								forceMount
								className="min-h-0 flex-1 overflow-hidden data-[state=inactive]:hidden"
							>
								{configurePane}
							</TabsContent>
						</Tabs>
					) : (
						<ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
							<ResizablePanel defaultSize="38%" minSize="25%" maxSize="60%">
								{configurePane}
							</ResizablePanel>
							<ResizableHandle withHandle />
							<ResizablePanel defaultSize="62%" minSize="35%">
								{chatPane}
							</ResizablePanel>
						</ResizablePanelGroup>
					)}
				</HareAgentProvider>
			</ClientOnly>
		</div>
	)
}

function AgentHeaderPersona({ agentId }: { agentId: string }) {
	const connection = useConnectionStatus()
	const { state: callState, voice } = useVoiceCall()
	const isThisCall = isCallLive(callState.phase) && callState.target?.agentId === agentId

	const personaState: PersonaState = (() => {
		if (isThisCall) {
			return voiceStatusToPersonaState({
				phase: callState.phase,
				status: voice.status,
				muted: voice.isMuted,
			})
		}
		switch (connection) {
			case 'connected':
				return 'idle'
			case 'connecting':
			case 'reconnecting':
				return 'thinking'
			case 'offline':
				return 'asleep'
		}
	})()

	return <Persona state={personaState} className="size-6 shrink-0" />
}

function PausedAgent(props: { orgId: string; agentId: string; name: string; canManage: boolean }) {
	const { orgId, agentId, name, canManage } = props
	const setPaused = useSetAgentPaused({ orgId, agentId })
	return (
		<>
			<SiteHeader title={name} leading={<Persona state="asleep" className="size-6 shrink-0" />}>
				<Button asChild variant="outline" size="sm" className="max-sm:size-8 max-sm:px-0">
					<Link to="/settings/$agentId" params={{ agentId }}>
						<SlidersHorizontalIcon />
						<span className="sr-only sm:not-sr-only">Settings</span>
					</Link>
				</Button>
			</SiteHeader>
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<PauseIcon />
					</EmptyMedia>
					<EmptyTitle>This agent is paused</EmptyTitle>
					<EmptyDescription>
						{canManage
							? 'Resume it to carry on where the conversation stopped.'
							: 'An owner or manager of this organization can resume it. Your conversation is kept.'}
					</EmptyDescription>
				</EmptyHeader>
				{canManage && (
					<EmptyContent>
						<Button disabled={setPaused.isPending} onClick={() => setPaused.mutate(false)}>
							<PlayIcon />
							Resume
						</Button>
					</EmptyContent>
				)}
			</Empty>
		</>
	)
}

/** Shown once the agent has a workflow to run. */
function WorkflowsLink({ agentId, orgId }: { agentId: string; orgId: string }) {
	const { data } = useQuery(agentDefinitionQuery(orgId, agentId))
	if (!data?.definition.workflows.length) return null
	return (
		<Button asChild variant="outline" size="sm" className="max-sm:size-8 max-sm:px-0">
			<Link to="/workflows/$agentId" params={{ agentId }}>
				<WorkflowIcon />
				<span className="sr-only sm:not-sr-only">Workflows</span>
			</Link>
		</Button>
	)
}

const STATUS_LABEL: Record<ConnectionStatus, string> = {
	connected: 'Connected',
	connecting: 'Connecting',
	reconnecting: 'Reconnecting',
	offline: 'Offline',
}

/** On phones a healthy connection is only a dot, its label kept for screen readers. */
function ConnectionBadge() {
	const status = useConnectionStatus()
	if (status === 'connected') {
		return (
			<Badge variant="secondary" className="max-sm:size-2 max-sm:bg-emerald-500 max-sm:p-0">
				<span className="max-sm:sr-only">{STATUS_LABEL[status]}</span>
			</Badge>
		)
	}
	return (
		<Badge variant="outline">
			{status === 'offline' ? null : <Spinner />}
			{STATUS_LABEL[status]}
		</Badge>
	)
}

function ChatError({ error, reset }: ErrorComponentProps) {
	const { name } = useAgentInfo()

	if (isStaleDeployError(error)) {
		return (
			<>
				<SiteHeader title={name} />
				<StaleUpdateFallback />
			</>
		)
	}

	return (
		<>
			<SiteHeader title={name} />
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<TriangleAlertIcon />
					</EmptyMedia>
					<EmptyTitle>Could not open this chat</EmptyTitle>
					<EmptyDescription>
						{import.meta.env.DEV
							? error instanceof Error
								? error.message
								: String(error)
							: 'Try again in a moment.'}
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button variant="outline" onClick={reset}>
						Try again
					</Button>
				</EmptyContent>
			</Empty>
		</>
	)
}
