import { AGENT_ADMIN_ROLES } from '@hare/core/schemas'
import type { PersonaLook } from '@hare/definition'
import { useQuery } from '@tanstack/react-query'
import { ClientOnly, createFileRoute, type ErrorComponentProps, Link } from '@tanstack/react-router'
import { PauseIcon, PlayIcon, SettingsIcon, TriangleAlertIcon } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
const loadAgentConfigurePane = () =>
	import('@/components/agent-configure-pane').then((m) => ({ default: m.AgentConfigurePane }))
const AgentConfigurePane = lazy(loadAgentConfigurePane)
import { AgentInspector, type InspectorTab } from '@/components/agent-inspector'
import { AgentPersona } from '@/components/persona/agent-persona'
import { Chat, type ChatHeaderPresence } from '@/components/chat'
import { AgentTitleMenu, ConnectionStatusText } from '@/components/chat-header'
import { StaleUpdateFallback } from '@/components/route-fallbacks'
import { SiteHeader } from '@/components/site-header'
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
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useVoiceCall, VoiceCall } from '@/components/voice-call'
import { useIsMobile } from '@/hooks/use-mobile'
import { useSetAgentPaused } from '@/lib/agent-pause'
import { agentsQuery } from '@/lib/agent-queries'
import { useAgentsLive } from '@/lib/db'
import { isStaleDeployError } from '@/lib/app-version'
import { HareAgentProvider } from '@/lib/hare-chat'
import type { PersonaState } from '@/lib/presence'
import { useAgentPersona } from '@/lib/use-persona'
import { cn } from '@/lib/utils'
import { callPresence, isCallLive } from '@/lib/voice-call'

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
	// time the chat has the whole screen and configuration opens in the inspector.
	const settingUp = search.setup === 1
	const [inspectorOpen, setInspectorOpen] = useState(false)
	const [mobileTab, setMobileTab] = useState<'chat' | 'configure'>(settingUp ? 'configure' : 'chat')
	const [inspectorTab, setInspectorTab] = useState<InspectorTab>('setup')
	const titleRef = useRef<HTMLButtonElement>(null)
	const [presence, setPresence] = useState<ChatHeaderPresence>({ state: 'idle', empty: true })
	const orgId = session.session.activeOrganizationId ?? ''
	const { look } = useAgentPersona({ orgId, agentId })
	// Only a change of state or emptiness re-renders the page.
	const reportPresence = useCallback((next: ChatHeaderPresence) => {
		setPresence((prev) => (prev.state === next.state && prev.empty === next.empty ? prev : next))
	}, [])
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
			if ((event.metaKey || event.ctrlKey) && event.key === '.') {
				event.preventDefault()
				setInspectorOpen((open) => !open)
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
	}, [paused, checking, focusChat])
	const { state: call } = useVoiceCall()
	const onCall = isCallLive(call.phase) && call.target?.agentId === agentId
	useEffect(() => {
		if (onCall) setMobileTab('chat')
	}, [onCall])
	const loading = <Spinner className="m-auto" />
	const configurePane = (
		<Suspense fallback={<div className="flex flex-1 p-6">{loading}</div>}>
			<AgentConfigurePane
				agentId={agentId}
				userId={session.user.id}
				showSetup={settingUp}
				showHeader={settingUp}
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
				onPresence={reportPresence}
			/>
		</div>
	)
	const titlePersona = (state: PersonaState) => (
		<AgentPersona look={look} state={state} className="size-8 shrink-0" />
	)
	const loadingHeader = (
		<SiteHeader title={name} leading={titlePersona('thinking')}>
			{loading}
		</SiteHeader>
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
	if (checking) return loadingHeader
	return (
		// The chat fills the inset and scrolls inside it (the inset variant has a 0.5rem margin from md up).
		<div className="flex h-svh flex-col md:h-[calc(100svh-1rem)]">
			<ClientOnly fallback={loadingHeader}>
				{/* The connect token is fetched before the socket opens; first-load errors reach errorComponent. */}
				<HareAgentProvider
					key={agentId}
					agentId={agentId}
					userId={session.user.id}
					fallback={loadingHeader}
				>
					<SiteHeader
						title={
							<AgentTitleMenu
								orgId={orgId}
								agentId={agentId}
								agentName={name}
								persona={
									presence.empty ? undefined : (
										<HeaderPersona agentId={agentId} look={look} state={presence.state} />
									)
								}
								triggerRef={titleRef}
								onPrepareDetails={() => void loadAgentConfigurePane()}
								onOpenDetails={(tab) => {
									if (tab) setInspectorTab(tab)
									setInspectorOpen(true)
								}}
							/>
						}
					>
						<ConnectionStatusText />
						<VoiceCall agentId={agentId} userId={session.user.id} agentName={name} look={look} />
					</SiteHeader>
					<AgentInspector
						orgId={orgId}
						agentId={agentId}
						userId={session.user.id}
						agentName={name}
						open={inspectorOpen}
						onOpenChange={setInspectorOpen}
						triggerRef={titleRef}
						tab={inspectorTab}
						onTabChange={setInspectorTab}
						setup={settingUp ? undefined : configurePane}
					/>
					{!settingUp ? (
						chatPane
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

/**
 * The compact persona beside the name. The one under the thread is what shows work in progress, so this
 * only changes for rest and for a call.
 */
function HeaderPersona({
	agentId,
	look,
	state,
}: {
	agentId: string
	look: PersonaLook
	state: PersonaState
}) {
	const { state: call, voice } = useVoiceCall()
	const onCall = isCallLive(call.phase) && call.target?.agentId === agentId
	const shown = onCall
		? callPresence({ phase: call.phase, voice }).state
		: state === 'asleep'
			? 'asleep'
			: 'idle'
	// While the thread's character is at work this one steps aside, keeping its place so the name stays put.
	// (A failure shows nothing down there, so it stays.)
	const busy = !onCall && state !== 'idle' && state !== 'asleep' && state !== 'error'
	return (
		<AgentPersona
			look={look}
			state={shown}
			className={cn('size-8 shrink-0', busy && 'invisible')}
		/>
	)
}

function PausedAgent(props: { orgId: string; agentId: string; name: string; canManage: boolean }) {
	const { orgId, agentId, name, canManage } = props
	const { look } = useAgentPersona({ orgId, agentId })
	const setPaused = useSetAgentPaused({ orgId, agentId })
	return (
		<>
			<SiteHeader
				title={name}
				leading={<AgentPersona look={look} state="asleep" className="size-8 shrink-0" />}
			>
				<Button asChild variant="outline" size="sm" className="max-sm:size-8 max-sm:px-0">
					<Link to="/settings/$agentId" params={{ agentId }}>
						<SettingsIcon />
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
