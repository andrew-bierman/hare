// Non-blocking voice call state, persistent call bar, and chat header call button.
// Spoken turns run in the same Think thread as typed ones; this only drives the call.
import { connectInstanceName } from '@hare/data/connect'
import { useVoiceAgent, WebSocketVoiceTransport } from 'agents/voice/react'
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
import { connectToken } from '@/lib/connect'
import { setVoiceLevel } from '@/lib/voice-level'
import {
	type ActiveCallTarget,
	type CallEvent,
	type CaptureDevice,
	type CallState,
	CONNECT_TIMEOUT_MESSAGE,
	callReducer,
	createBrowserVoiceAudioInput,
	INITIAL_CALL_STATE,
	InterruptibleVoiceTransport,
	isCallLive,
	MIC_DENIED_MESSAGE,
	MIC_UNAVAILABLE_MESSAGE,
	PlaybackTracker,
	prepareCall,
	shouldGateVoiceMic,
	type VoiceAgentStatus,
	voiceInterruptThreshold,
} from '@/lib/voice-call'
export { ActiveCallBar, CallDock, CallStage, VoiceCall } from './voice-call-controls'

const PROBLEM_TOAST = { id: 'call-problem', duration: Number.POSITIVE_INFINITY, closeButton: true }
/** Covers a socket that never opens and a server that never answers; neither reports an end by itself. */
const CONNECT_TIMEOUT_MS = 30_000

export interface LiveVoiceSnapshot {
	status: VoiceAgentStatus
	isMuted: boolean
	interimTranscript: string | null
	connected: boolean
	/** The microphone the browser is actually capturing from; unset until capture starts. */
	activeMic: CaptureDevice | undefined
}

const IDLE_VOICE_SNAPSHOT: LiveVoiceSnapshot = {
	status: 'idle',
	isMuted: false,
	interimTranscript: null,
	connected: false,
	activeMic: undefined,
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
				current.connected === next.connected &&
				current.activeMic === next.activeMic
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
	const [playing, setPlaying] = useState(false)
	const [playback] = useState(() => new PlaybackTracker({ onChange: setPlaying }))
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
				playback,
			),
		[instanceName, token, playback],
	)
	const [activeMic, setActiveMic] = useState<CaptureDevice | undefined>(undefined)
	const audioInput = useMemo(
		() =>
			createBrowserVoiceAudioInput({
				getDeviceId: () => micDeviceIdRef.current,
				onDevice: setActiveMic,
				shouldGate: () => shouldGateVoiceMic({ allowBargeIn, playing: playback.playing }),
			}),
		[allowBargeIn, playback],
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

	// Capture reads the chosen microphone only when it starts, so a change during a call restarts it.
	const appliedMicRef = useRef(micDeviceId)
	useEffect(() => {
		if (appliedMicRef.current === micDeviceId) return
		appliedMicRef.current = micDeviceId
		if (phase !== 'in-call') return
		audioInput.stop()
		void Promise.resolve(audioInput.start()).catch(() => {
			toast.error(MIC_UNAVAILABLE_MESSAGE, PROBLEM_TOAST)
		})
	}, [micDeviceId, phase, audioInput])

	const interrupt = useCallback(() => {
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
			// Audible speech outlasts the server's `speaking`, and Interrupt has to outlast it too.
			status: playing ? 'speaking' : voice.status,
			isMuted: voice.isMuted,
			interimTranscript: voice.interimTranscript,
			connected: voice.connected,
			activeMic,
		})
	}, [
		snapshotStore,
		playing,
		voice.status,
		voice.isMuted,
		voice.interimTranscript,
		voice.connected,
		activeMic,
	])

	// The persona follows the member's voice while it listens.
	useEffect(() => {
		setVoiceLevel(voice.status === 'listening' && !voice.isMuted ? voice.audioLevel : 0)
	}, [voice.audioLevel, voice.status, voice.isMuted])
	useEffect(() => () => setVoiceLevel(0), [])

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
