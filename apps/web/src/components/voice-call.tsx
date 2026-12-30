// Non-blocking voice call state, persistent call bar, and chat header call button.
// Spoken turns run in the same Think thread as typed ones; this only drives the call.
import {
	createContext,
	lazy,
	type ReactNode,
	Suspense,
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
import {
	type ActiveCallTarget,
	type CallState,
	type CaptureDevice,
	callReducer,
	INITIAL_CALL_STATE,
	isCallLive,
	MIC_DENIED_MESSAGE,
	prepareCall,
	type VoiceAgentStatus,
} from '@/lib/voice-call'
import { ActiveCallBar, CallDock, loadVoiceCallLiveUi, VoiceCall } from './voice-call-controls'

export { ActiveCallBar, CallDock, VoiceCall }

export const loadVoiceSocketBridge = () => import('./voice-call-socket-bridge')
const LazyVoiceSocketBridge = lazy(loadVoiceSocketBridge)

export const PROBLEM_TOAST = {
	id: 'call-problem',
	duration: Number.POSITIVE_INFINITY,
	closeButton: true,
}

export interface LiveVoiceSnapshot {
	status: VoiceAgentStatus
	isMuted: boolean
	interimTranscript: string | null
	connected: boolean
	/** The microphone the browser is actually capturing from; unset until capture starts. */
	activeMic: CaptureDevice | undefined
}

export const IDLE_VOICE_SNAPSHOT: LiveVoiceSnapshot = {
	status: 'idle',
	isMuted: false,
	interimTranscript: null,
	connected: false,
	activeMic: undefined,
}

export interface VoiceControls {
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

export interface VoiceSnapshotStore {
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

/** Mounted in `__root` so an active call survives route navigation across the app. */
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
		// Warm the live call controls and WebSocket voice transport chunks in parallel with mic + token setup.
		void loadVoiceSocketBridge()
		void loadVoiceCallLiveUi()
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
				<Suspense fallback={null}>
					<LazyVoiceSocketBridge
						target={state.target}
						token={state.token}
						phase={state.phase}
						micDeviceId={micDeviceId}
						dispatch={dispatch}
						controlsRef={controlsRef}
						snapshotStore={snapshotStore}
					/>
				</Suspense>
			)}
			{children}
		</VoiceCallContext>
	)
}
