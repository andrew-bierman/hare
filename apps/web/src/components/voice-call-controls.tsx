import { Link, useMatchRoute } from '@tanstack/react-router'
import { ArrowLeftIcon, HandIcon, MicIcon, MicOffIcon, PhoneIcon, PhoneOffIcon } from 'lucide-react'
import { useSyncExternalStore } from 'react'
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
import { useHareSettings } from '@/lib/hare-chat'
import { getSecondTickerSnapshot, subscribeSecondTicker } from '@/lib/tool-call-summary'
import {
	type CallState,
	callStatusLabel,
	formatCallDuration,
	isCallLive,
	voiceStatusToPersonaState,
} from '@/lib/voice-call'
import { type LiveVoiceSnapshot, useVoiceCall } from './voice-call'

const noopSubscribe = () => () => {}

function useCallElapsed(startedAt: number | null): string | null {
	const now = useSyncExternalStore(
		startedAt !== null ? subscribeSecondTicker : noopSubscribe,
		getSecondTickerSnapshot,
		() => startedAt ?? 0,
	)
	if (startedAt === null) return null
	return formatCallDuration(Math.max(0, now - startedAt))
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
				aria-label={
					isOtherCall && state.target
						? `Call unavailable: in a call with ${state.target.agentName}`
						: undefined
				}
				onClick={() => void startCall({ agentId, userId, agentName, allowBargeIn })}
			>
				<PhoneIcon data-icon="inline-start" />
				Call
			</Button>
		</div>
	)
}
