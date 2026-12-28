// Non-blocking voice call state, persistent call bar, and chat header call button.
// Spoken turns run in the same Think thread as typed ones; this only drives the call.
import { connectInstanceName } from '@hare/data/connect'
import { Link, useMatchRoute } from '@tanstack/react-router'
import { useVoiceAgent, WebSocketVoiceTransport } from 'agents/voice/react'
import { ArrowLeftIcon, HandIcon, MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon } from 'lucide-react'
import {
	createContext,
	type ReactNode,
	use,
	useCallback,
	useEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
	useSyncExternalStore,
} from 'react'
import { toast } from 'sonner'
import {
	MicSelector,
	MicSelectorContent,
	MicSelectorEmpty,
	MicSelectorInput,
	MicSelectorItem,
	MicSelectorLabel,
	MicSelectorList,
	MicSelectorTrigger,
	MicSelectorValue,
} from '@/components/ai-elements/mic-selector'
import { Persona } from '@/components/ai-elements/persona'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { connectToken } from '@/lib/connect'
import { useHareSettings } from '@/lib/hare-chat'
import {
	type ActiveCallTarget,
	type CallEvent,
	type CallState,
	CONNECT_TIMEOUT_MESSAGE,
	callReducer,
	callStatusLabel,
	createBrowserVoiceAudioInput,
	formatCallDuration,
	INITIAL_CALL_STATE,
	InterruptibleVoiceTransport,
	isCallLive,
	MIC_DENIED_MESSAGE,
	MIC_UNAVAILABLE_MESSAGE,
	prepareCall,
	shouldGateVoiceMic,
	type VoiceAgentStatus,
	voiceInterruptThreshold,
	voiceStatusToPersonaState,
} from '@/lib/voice-call'

const PROBLEM_TOAST = { id: 'call-problem', duration: Number.POSITIVE_INFINITY, closeButton: true }
/** Covers a socket that never opens and a server that never answers; neither reports an end by itself. */
const CONNECT_TIMEOUT_MS = 30_000

interface LiveVoiceSnapshot {
	status: VoiceAgentStatus
	isMuted: boolean
	interimTranscript: string | null
	connected: boolean
}

const IDLE_VOICE_SNAPSHOT: LiveVoiceSnapshot = {
	status: 'idle',
	isMuted: false,
	interimTranscript: null,
	connected: false,
}

interface VoiceControls {
	endCall: () => void
	toggleMute: () => void
	interrupt: () => void
}

interface VoiceCallContextValue {
	state: CallState
	voice: LiveVoiceSnapshot
	micDeviceId: string | undefined
	setMicDeviceId: (deviceId: string | undefined) => void
	startCall: (target: ActiveCallTarget) => Promise<void>
	endCall: () => void
	toggleMute: () => void
	interrupt: () => void
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null)

export function useVoiceCall() {
	const value = use(VoiceCallContext)
	if (!value) throw new Error('useVoiceCall needs a VoiceCallProvider')
	return value
}

interface VoiceSnapshotStore {
	getSnapshot: () => LiveVoiceSnapshot
	subscribe: (listener: () => void) => () => void
	set: (next: LiveVoiceSnapshot) => void
}

function createVoiceSnapshotStore(): VoiceSnapshotStore {
	let current = IDLE_VOICE_SNAPSHOT
	const listeners = new Set<() => void>()
	return {
		getSnapshot: () => current,
		subscribe: (listener) => {
			listeners.add(listener)
			return () => {
				listeners.delete(listener)
			}
		},
		set: (next) => {
			if (
				current.status === next.status &&
				current.isMuted === next.isMuted &&
				current.interimTranscript === next.interimTranscript &&
				current.connected === next.connected
			) {
				return
			}
			current = next
			for (const listener of listeners) listener()
		},
	}
}

/** Mounted in `_app` so an active call survives route navigation across the app. */
export function VoiceCallProvider({ children }: { children: ReactNode }) {
	const [state, dispatch] = useReducer(callReducer, INITIAL_CALL_STATE)
	const [snapshotStore] = useState(createVoiceSnapshotStore)
	const voice = useSyncExternalStore(
		snapshotStore.subscribe,
		snapshotStore.getSnapshot,
		snapshotStore.getSnapshot,
	)
	const [micDeviceId, setMicDeviceId] = useState<string | undefined>(undefined)
	const micDeviceIdRef = useRef(micDeviceId)
	const stateRef = useRef(state)
	useEffect(() => {
		micDeviceIdRef.current = micDeviceId
		stateRef.current = state
	}, [micDeviceId, state])
	const controlsRef = useRef<VoiceControls | null>(null)
	// Changes on every start and end, so a slow start can tell that it was given up.
	const attemptRef = useRef(0)

	useEffect(
		() => () => {
			attemptRef.current++
		},
		[],
	)

	const startCall = useCallback(async (target: ActiveCallTarget) => {
		const current = stateRef.current
		if (isCallLive(current.phase)) {
			if (current.target && current.target.agentId !== target.agentId) {
				toast.info(`End your call with ${current.target.agentName} before starting another call.`)
			}
			return
		}
		toast.dismiss(PROBLEM_TOAST.id)
		dispatch({ type: 'request-mic', target })
		const attempt = ++attemptRef.current
		const event = await prepareCall({
			checkMicrophone: async () => {
				const audio = micDeviceIdRef.current
					? { deviceId: { ideal: micDeviceIdRef.current } }
					: true
				const stream = await navigator.mediaDevices.getUserMedia({ audio })
				for (const track of stream.getTracks()) track.stop()
			},
			issueToken: async () => (await connectToken({ agentId: target.agentId })).token,
			isCurrent: () => attemptRef.current === attempt,
		})
		if (!event) return
		if (event.type === 'mic-denied') toast.error(MIC_DENIED_MESSAGE, PROBLEM_TOAST)
		if (event.type === 'start-failed') toast.error(event.message, PROBLEM_TOAST)
		dispatch(event)
	}, [])

	const endCall = useCallback(() => {
		attemptRef.current++
		controlsRef.current?.endCall()
		controlsRef.current = null
		snapshotStore.set(IDLE_VOICE_SNAPSHOT)
		toast.dismiss(PROBLEM_TOAST.id)
		dispatch({ type: 'end' })
	}, [snapshotStore])

	const toggleMute = useCallback(() => {
		controlsRef.current?.toggleMute()
	}, [])

	const interrupt = useCallback(() => {
		controlsRef.current?.interrupt()
	}, [])

	const value = useMemo<VoiceCallContextValue>(
		() => ({
			state,
			voice,
			micDeviceId,
			setMicDeviceId,
			startCall,
			endCall,
			toggleMute,
			interrupt,
		}),
		[state, voice, micDeviceId, startCall, endCall, toggleMute, interrupt],
	)

	const socketActive =
		(state.phase === 'connecting' || state.phase === 'in-call') &&
		state.token !== null &&
		state.target !== null

	return (
		<VoiceCallContext value={value}>
			{socketActive && state.target && state.token && (
				<VoiceSocketBridge
					target={state.target}
					token={state.token}
					phase={state.phase}
					micDeviceId={micDeviceId}
					dispatch={dispatch}
					controlsRef={controlsRef}
					snapshotStore={snapshotStore}
				/>
			)}
			{children}
		</VoiceCallContext>
	)
}

function VoiceSocketBridge({
	target,
	token,
	phase,
	micDeviceId,
	dispatch,
	controlsRef,
	snapshotStore,
}: {
	target: ActiveCallTarget
	token: string
	phase: CallState['phase']
	micDeviceId: string | undefined
	dispatch: React.Dispatch<CallEvent>
	controlsRef: React.RefObject<VoiceControls | null>
	snapshotStore: VoiceSnapshotStore
}) {
	const started = useRef(false)
	const allowBargeIn = target.allowBargeIn ?? false
	const statusRef = useRef<VoiceAgentStatus>('idle')
	const manuallyInterruptedRef = useRef(false)
	const micDeviceIdRef = useRef(micDeviceId)
	useEffect(() => {
		micDeviceIdRef.current = micDeviceId
	}, [micDeviceId])

	const instanceName = connectInstanceName(target.agentId, target.userId)
	const transport = useMemo(
		() =>
			new InterruptibleVoiceTransport(
				new WebSocketVoiceTransport({
					agent: 'hare-chat',
					name: instanceName,
					query: { hare_token: token },
				}),
			),
		[instanceName, token],
	)
	const audioInput = useMemo(
		() =>
			createBrowserVoiceAudioInput({
				getDeviceId: () => micDeviceIdRef.current,
				shouldGate: () =>
					shouldGateVoiceMic({
						allowBargeIn,
						status: statusRef.current,
						manuallyInterrupted: manuallyInterruptedRef.current,
					}),
			}),
		[allowBargeIn],
	)

	const voice = useVoiceAgent({
		agent: 'hare-chat',
		name: instanceName,
		query: { hare_token: token },
		transport,
		audioInput,
		interruptThreshold: voiceInterruptThreshold(allowBargeIn),
		enabled: true,
	})

	useEffect(() => {
		statusRef.current = voice.status
		if (voice.status !== 'speaking') manuallyInterruptedRef.current = false
	}, [voice.status])

	const interrupt = useCallback(() => {
		if (statusRef.current !== 'speaking') return
		manuallyInterruptedRef.current = true
		transport.interrupt()
	}, [transport])

	useEffect(() => {
		controlsRef.current = { endCall: voice.endCall, toggleMute: voice.toggleMute, interrupt }
		return () => {
			controlsRef.current = null
		}
	}, [controlsRef, voice.endCall, voice.toggleMute, interrupt])

	useEffect(() => {
		snapshotStore.set({
			status: voice.status,
			isMuted: voice.isMuted,
			interimTranscript: voice.interimTranscript,
			connected: voice.connected,
		})
	}, [snapshotStore, voice.status, voice.isMuted, voice.interimTranscript, voice.connected])

	useEffect(() => {
		if (phase !== 'connecting' || !voice.connected || started.current) return
		started.current = true
		void voice.startCall().catch((error: unknown) => {
			if (!started.current) return
			started.current = false
			const blocked =
				error instanceof DOMException &&
				(error.name === 'NotAllowedError' || error.name === 'SecurityError')
			const message = blocked ? MIC_DENIED_MESSAGE : MIC_UNAVAILABLE_MESSAGE
			toast.error(message, PROBLEM_TOAST)
			dispatch({ type: 'start-failed', message })
		})
	}, [phase, voice.connected, voice.startCall, dispatch])

	useEffect(() => {
		if (phase !== 'connecting') return
		const id = window.setTimeout(() => {
			toast.error(CONNECT_TIMEOUT_MESSAGE, PROBLEM_TOAST)
			dispatch({ type: 'start-failed', message: CONNECT_TIMEOUT_MESSAGE })
		}, CONNECT_TIMEOUT_MS)
		return () => window.clearTimeout(id)
	}, [phase, dispatch])

	// Failed speech or a dead microphone leaves the call up, where silence looks like listening. A failed turn can
	// still go unseen: the server follows its error with `listening`, which clears it, maybe in the same render.
	// Runs before the effect below, whose message replaces this one when the error ends the call.
	useEffect(() => {
		if (phase !== 'in-call' || !voice.error) return
		toast.error(voice.error, { id: PROBLEM_TOAST.id })
	}, [phase, voice.error])

	useEffect(() => {
		const next = callReducer(
			{ phase, target, token, startedAt: null, error: null },
			{
				type: 'voice-state',
				status: voice.status,
				connected: voice.connected,
				error: phase === 'connecting' && !started.current ? null : voice.error,
				now: Date.now(),
			},
		)
		if (next.phase === phase) return
		if (next.phase === 'error' || next.phase === 'dropped') {
			voice.endCall()
			started.current = false
			snapshotStore.set(IDLE_VOICE_SNAPSHOT)
			if (next.error) toast.error(next.error, PROBLEM_TOAST)
		}
		dispatch({
			type: 'voice-state',
			status: voice.status,
			connected: voice.connected,
			error: phase === 'connecting' && !started.current ? null : voice.error,
			now: Date.now(),
		})
	}, [
		phase,
		target,
		token,
		voice.status,
		voice.connected,
		voice.error,
		voice.endCall,
		dispatch,
		snapshotStore,
	])

	return null
}

function useCallElapsed(startedAt: number | null): string | null {
	const [now, setNow] = useState(() => Date.now())
	useEffect(() => {
		if (startedAt === null) return
		setNow(Date.now())
		const id = window.setInterval(() => setNow(Date.now()), 1000)
		return () => window.clearInterval(id)
	}, [startedAt])
	if (startedAt === null) return null
	return formatCallDuration(now - startedAt)
}

/** Compact persistent bar shown across the app while a call is live outside its chat route. */
export function ActiveCallBar() {
	const { state, voice, endCall, toggleMute, interrupt } = useVoiceCall()
	const matchRoute = useMatchRoute()
	const elapsed = useCallElapsed(state.startedAt)

	if (!isCallLive(state.phase) || !state.target) return null
	const onCallChat = Boolean(
		matchRoute({ to: '/chat/$agentId', params: { agentId: state.target.agentId } }),
	)
	if (onCallChat) return null

	const inCall = state.phase === 'in-call'
	const label = callStatusLabel({
		phase: state.phase,
		status: voice.status,
		muted: voice.isMuted,
		agentName: state.target.agentName,
	})
	const personaState = voiceStatusToPersonaState({
		phase: state.phase,
		status: voice.status,
		muted: voice.isMuted,
	})

	return (
		<div
			role="region"
			aria-label="Active call"
			className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b bg-background/95 px-3 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/80"
		>
			<div className="flex min-w-0 items-center gap-2">
				<Persona state={personaState} className="size-6 shrink-0" />
				<Link
					to="/chat/$agentId"
					params={{ agentId: state.target.agentId }}
					className="truncate font-medium text-sm hover:underline"
				>
					{state.target.agentName}
				</Link>
				<Badge
					variant={inCall ? 'secondary' : 'outline'}
					className="hidden shrink-0 sm:inline-flex"
				>
					{label}
				</Badge>
				{elapsed && (
					<span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
						{elapsed}
					</span>
				)}
			</div>
			<div className="flex shrink-0 items-center gap-1.5">
				<Button variant="ghost" size="sm" asChild>
					<Link to="/chat/$agentId" params={{ agentId: state.target.agentId }}>
						<ArrowLeftIcon data-icon="inline-start" />
						<span className="hidden sm:inline">Back to chat</span>
					</Link>
				</Button>
				{inCall && voice.status === 'speaking' && (
					<Button variant="outline" size="sm" onClick={interrupt} aria-label="Interrupt">
						<HandIcon data-icon="inline-start" />
						<span className="hidden sm:inline">Interrupt</span>
					</Button>
				)}
				{inCall && (
					<Button
						variant="outline"
						size="icon-sm"
						onClick={toggleMute}
						aria-label={voice.isMuted ? 'Unmute' : 'Mute'}
						aria-pressed={voice.isMuted}
					>
						{voice.isMuted ? <MicOffIcon /> : <MicIcon />}
					</Button>
				)}
				<Button variant="destructive" size="sm" onClick={endCall}>
					<PhoneOffIcon data-icon="inline-start" />
					End
				</Button>
			</div>
		</div>
	)
}

/** The call's status under the chat header on phones, where the header has no room for its badge. */
export function CallStatusBar({ agentId, agentName }: { agentId: string; agentName: string }) {
	const { state, voice } = useVoiceCall()
	const isThisCall = isCallLive(state.phase) && state.target?.agentId === agentId
	const elapsed = useCallElapsed(isThisCall ? state.startedAt : null)
	if (!isThisCall) return null
	const personaState = voiceStatusToPersonaState({
		phase: state.phase,
		status: voice.status,
		muted: voice.isMuted,
	})
	return (
		<div className="flex shrink-0 items-center gap-2 border-b px-4 py-1.5 text-xs sm:hidden">
			<Persona state={personaState} className="size-5 shrink-0" />
			<span role="status" className="max-w-1/2 shrink-0 truncate font-medium">
				{callStatusLabel({
					phase: state.phase,
					status: voice.status,
					muted: voice.isMuted,
					agentName,
				})}
			</span>
			{state.phase === 'in-call' && voice.interimTranscript && (
				<span className="min-w-0 truncate text-muted-foreground">{voice.interimTranscript}</span>
			)}
			{elapsed && (
				<span className="ml-auto shrink-0 font-mono text-muted-foreground tabular-nums">
					{elapsed}
				</span>
			)}
		</div>
	)
}

/** Shown in the chat header only when the agent's definition has voice enabled. */
export function VoiceCall({
	agentId,
	userId,
	agentName,
}: {
	agentId: string
	userId: string
	agentName: string
}) {
	const agentSettings = useHareSettings()?.agent
	const voiceEnabled = agentSettings?.voiceEnabled ?? false
	const allowBargeIn = agentSettings?.voiceInterruptOnSpeech ?? false
	if (!voiceEnabled) return null
	return (
		<CallControl
			agentId={agentId}
			userId={userId}
			agentName={agentName}
			allowBargeIn={allowBargeIn}
		/>
	)
}

function ActiveCallControls({
	agentName,
	elapsed,
	phase,
	voice,
	interrupt,
	toggleMute,
	endCall,
}: {
	agentName: string
	elapsed: string | null
	phase: CallState['phase']
	voice: LiveVoiceSnapshot
	interrupt: () => void
	toggleMute: () => void
	endCall: () => void
}) {
	const inCall = phase === 'in-call'
	const label = callStatusLabel({
		phase,
		status: voice.status,
		muted: voice.isMuted,
		agentName,
	})
	const personaState = voiceStatusToPersonaState({
		phase,
		status: voice.status,
		muted: voice.isMuted,
	})
	return (
		<>
			<Persona state={personaState} className="hidden size-7 shrink-0 sm:inline-flex" />
			<Badge
				variant={inCall ? 'default' : 'secondary'}
				role="status"
				aria-live="polite"
				className="hidden max-w-60 truncate sm:inline-flex"
			>
				{inCall && voice.interimTranscript
					? voice.interimTranscript
					: elapsed
						? `${label} · ${elapsed}`
						: label}
			</Badge>
			{inCall && voice.status === 'speaking' && (
				<Button
					variant="outline"
					size="sm"
					className="max-sm:size-8 max-sm:px-0 max-sm:has-data-[icon=inline-start]:pl-0"
					onClick={interrupt}
					aria-label="Interrupt"
				>
					<HandIcon data-icon="inline-start" />
					<span className="max-sm:sr-only">Interrupt</span>
				</Button>
			)}
			{inCall && (
				<Button
					variant="outline"
					size="icon"
					onClick={toggleMute}
					aria-label={voice.isMuted ? 'Unmute' : 'Mute'}
					aria-pressed={voice.isMuted}
				>
					{voice.isMuted ? <MicOffIcon /> : <MicIcon />}
				</Button>
			)}
			<Button
				variant="destructive"
				size="sm"
				className="max-sm:size-8 max-sm:px-0 max-sm:has-data-[icon=inline-start]:pl-0"
				onClick={endCall}
			>
				<PhoneOffIcon data-icon="inline-start" />
				<span className="max-sm:sr-only">End</span>
			</Button>
		</>
	)
}

function CallControl({
	agentId,
	userId,
	agentName,
	allowBargeIn,
}: {
	agentId: string
	userId: string
	agentName: string
	allowBargeIn: boolean
}) {
	const { state, voice, micDeviceId, setMicDeviceId, startCall, endCall, toggleMute, interrupt } =
		useVoiceCall()
	const isThisCall = isCallLive(state.phase) && state.target?.agentId === agentId
	const isOtherCall = isCallLive(state.phase) && state.target?.agentId !== agentId
	const elapsed = useCallElapsed(isThisCall ? state.startedAt : null)

	if (isThisCall) {
		return (
			<ActiveCallControls
				agentName={agentName}
				elapsed={elapsed}
				phase={state.phase}
				voice={voice}
				interrupt={interrupt}
				toggleMute={toggleMute}
				endCall={endCall}
			/>
		)
	}

	return (
		<div className="flex items-center gap-1.5">
			<MicSelector value={micDeviceId} onValueChange={setMicDeviceId}>
				<MicSelectorTrigger
					size="sm"
					disabled={isOtherCall}
					aria-label="Select microphone"
					className="hidden max-w-28 sm:inline-flex lg:max-w-44"
				>
					<MicIcon className="size-3.5 shrink-0 text-muted-foreground" />
					<MicSelectorValue className="truncate" />
				</MicSelectorTrigger>
				<MicSelectorContent>
					<MicSelectorInput />
					<MicSelectorList>
						{(devices) =>
							devices.length === 0 ? (
								<MicSelectorEmpty />
							) : (
								devices.map((device) => (
									<MicSelectorItem key={device.deviceId} value={device.deviceId}>
										<MicSelectorLabel device={device} />
									</MicSelectorItem>
								))
							)
						}
					</MicSelectorList>
				</MicSelectorContent>
			</MicSelector>
			<Button
				variant="outline"
				size="sm"
				disabled={isOtherCall}
				title={isOtherCall && state.target ? `In a call with ${state.target.agentName}` : undefined}
				onClick={() => void startCall({ agentId, userId, agentName, allowBargeIn })}
			>
				<PhoneIcon data-icon="inline-start" />
				Call
			</Button>
		</div>
	)
}
