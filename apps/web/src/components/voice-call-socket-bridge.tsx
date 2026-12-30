import { connectInstanceName } from '@hare/data/connect'
import { useVoiceAgent, WebSocketVoiceTransport } from 'agents/voice/react'
import {
	type Dispatch,
	type RefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from 'react'
import { toast } from 'sonner'
import {
	type ActiveCallTarget,
	type CallEvent,
	type CallState,
	type CaptureDevice,
	CONNECT_TIMEOUT_MESSAGE,
	callReducer,
	createBrowserVoiceAudioInput,
	InterruptibleVoiceTransport,
	MIC_DENIED_MESSAGE,
	MIC_UNAVAILABLE_MESSAGE,
	PlaybackTracker,
	shouldGateVoiceMic,
	voiceInterruptThreshold,
} from '@/lib/voice-call'
import {
	IDLE_VOICE_SNAPSHOT,
	PROBLEM_TOAST,
	type VoiceControls,
	type VoiceSnapshotStore,
} from './voice-call'

/** Covers a socket that never opens and a server that never answers; neither reports an end by itself. */
const CONNECT_TIMEOUT_MS = 30_000

export default function VoiceSocketBridge({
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
	dispatch: Dispatch<CallEvent>
	controlsRef: RefObject<VoiceControls | null>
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
