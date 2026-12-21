// Call button and live call status badge, ported from Tern `src/client/voice.tsx`.
// Spoken turns run in the same Think thread as typed ones; this only drives the call.
import { connectInstanceName } from '@hare/data/connect'
import { useVoiceAgent } from 'agents/voice/react'
import { MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { connectToken } from '@/lib/connect'
import { useHareSettings } from '@/lib/hare-chat'

type Phase =
	'idle' | 'requesting-mic' | 'mic-denied' | 'connecting' | 'in-call' | 'dropped' | 'error'

const MIC_DENIED =
	'Microphone access is blocked. Allow the microphone for this site in your browser settings, then call again.'
const DROPPED = 'Call dropped. Everything said so far is in the thread.'
const PROBLEM_TOAST = { id: 'call-problem', duration: Number.POSITIVE_INFINITY, closeButton: true }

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
	const voiceEnabled = useHareSettings()?.agent?.voiceEnabled ?? false
	if (!voiceEnabled) return null
	return <CallControl agentId={agentId} userId={userId} agentName={agentName} />
}

function CallControl({
	agentId,
	userId,
	agentName,
}: {
	agentId: string
	userId: string
	agentName: string
}) {
	const [phase, setPhase] = useState<Phase>('idle')
	const [token, setToken] = useState<string | null>(null)
	const started = useRef(false)

	// Open the voice socket only while placing or holding a call, with a fresh connect token.
	const live = (phase === 'connecting' || phase === 'in-call') && token !== null
	const voice = useVoiceAgent({
		agent: 'hare-chat',
		name: connectInstanceName(agentId, userId),
		query: token ? { hare_token: token } : undefined,
		enabled: live,
	})

	useEffect(() => {
		if (phase !== 'connecting' || !voice.connected || started.current) return
		started.current = true
		void voice.startCall()
	}, [phase, voice.connected, voice.startCall])

	useEffect(() => {
		const fail = (next: Phase, message: string) => {
			voice.endCall()
			started.current = false
			setToken(null)
			toast.error(message, PROBLEM_TOAST)
			setPhase(next)
		}
		if (phase === 'connecting') {
			if (voice.status !== 'idle') {
				setPhase('in-call')
			} else if (started.current && voice.error) {
				fail('error', voice.error)
			}
			return
		}
		if (phase !== 'in-call') return
		if (!voice.connected) {
			fail('dropped', DROPPED)
		} else if (voice.status === 'idle') {
			fail(voice.error ? 'error' : 'dropped', voice.error ?? DROPPED)
		}
	}, [phase, voice.status, voice.connected, voice.error, voice.endCall])

	async function call() {
		toast.dismiss(PROBLEM_TOAST.id)
		setPhase('requesting-mic')
		try {
			const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
			for (const track of stream.getTracks()) track.stop()
		} catch {
			toast.error(MIC_DENIED, PROBLEM_TOAST)
			setPhase('mic-denied')
			return
		}
		try {
			const issued = await connectToken({ data: { agentId } })
			started.current = false
			setToken(issued.token)
			setPhase('connecting')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not start call', PROBLEM_TOAST)
			setPhase('error')
		}
	}

	function hangUp() {
		voice.endCall()
		started.current = false
		setToken(null)
		toast.dismiss(PROBLEM_TOAST.id)
		setPhase('idle')
	}

	const inCall = phase === 'in-call'
	const label = statusLabel({ phase, status: voice.status, muted: voice.isMuted, agentName })

	if (phase === 'requesting-mic' || phase === 'connecting' || inCall) {
		return (
			<>
				<Badge variant={inCall ? 'default' : 'secondary'} role="status" aria-live="polite">
					{inCall && voice.interimTranscript ? voice.interimTranscript : label}
				</Badge>
				{inCall && (
					<Button
						variant="outline"
						size="icon"
						onClick={voice.toggleMute}
						aria-label={voice.isMuted ? 'Unmute' : 'Mute'}
						aria-pressed={voice.isMuted}
					>
						{voice.isMuted ? <MicOffIcon /> : <MicIcon />}
					</Button>
				)}
				<Button variant="destructive" size="sm" onClick={hangUp}>
					<PhoneOffIcon data-icon="inline-start" />
					End
				</Button>
			</>
		)
	}

	return (
		<Button variant="outline" size="sm" onClick={call}>
			<PhoneIcon data-icon="inline-start" />
			Call
		</Button>
	)
}

function statusLabel(options: {
	phase: Phase
	status: 'idle' | 'listening' | 'thinking' | 'speaking'
	muted: boolean
	agentName: string
}) {
	const { phase, status, muted, agentName } = options
	if (phase === 'requesting-mic') return 'Allow microphone…'
	if (phase === 'connecting') return 'Connecting…'
	if (muted) return 'Muted'
	if (status === 'speaking') return `${agentName} is speaking`
	if (status === 'thinking') return 'Thinking…'
	return 'Listening'
}
