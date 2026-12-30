import { Link, useMatchRoute } from '@tanstack/react-router'
import {
	ArrowLeftIcon,
	EllipsisIcon,
	HandIcon,
	MicIcon,
	MicOffIcon,
	PhoneIcon,
	PhoneOffIcon,
} from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { MicSelectorLabel, useAudioDevices } from '@/components/ai-elements/mic-selector'
import { Persona } from '@/components/ai-elements/persona'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useHareSettings } from '@/lib/hare-chat'
import { getSecondTickerSnapshot, subscribeSecondTicker } from '@/lib/tool-call-summary'
import {
	callStatusLabel,
	formatCallDuration,
	isCallLive,
	voiceStatusToPersonaState,
} from '@/lib/voice-call'
import { useVoiceCall } from './voice-call'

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

/** The call on its own chat: state, live caption and controls, above the composer. */
export function CallDock({ agentId, agentName }: { agentId: string; agentName: string }) {
	const { state, voice, setMicDeviceId, endCall, toggleMute, interrupt } = useVoiceCall()
	const isThisCall = isCallLive(state.phase) && state.target?.agentId === agentId
	const elapsed = useCallElapsed(isThisCall ? state.startedAt : null)
	if (!isThisCall) return null
	const inCall = state.phase === 'in-call'
	const label = callStatusLabel({
		phase: state.phase,
		status: voice.status,
		muted: voice.isMuted,
		agentName,
	})
	const personaState = voiceStatusToPersonaState({
		phase: state.phase,
		status: voice.status,
		muted: voice.isMuted,
	})
	return (
		<div
			role="region"
			aria-label="Call"
			className="flex flex-col gap-2 rounded-xl border bg-card p-3 shadow-xs"
		>
			<div className="flex items-center gap-3">
				<Persona state={personaState} className="size-10 shrink-0" />
				<div className="flex min-w-0 flex-1 flex-col">
					<div className="flex items-baseline gap-2 text-sm">
						<span role="status" className="truncate font-medium" title={label}>
							{label}
						</span>
						{elapsed && (
							<span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
								{elapsed}
							</span>
						)}
					</div>
					{inCall && voice.interimTranscript && (
						<p className="line-clamp-2 text-muted-foreground text-sm">{voice.interimTranscript}</p>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1.5">
					{inCall && voice.status === 'speaking' && (
						<Button variant="outline" size="icon-sm" onClick={interrupt} aria-label="Interrupt">
							<HandIcon />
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
					{inCall && (
						<CallMoreMenu value={voice.activeMic?.deviceId} onValueChange={setMicDeviceId} />
					)}
					<Button variant="destructive" size="sm" onClick={endCall}>
						<PhoneOffIcon data-icon="inline-start" />
						End
					</Button>
				</div>
			</div>
		</div>
	)
}

/** Call options, the microphone among them. Mounted once capture runs: before then devices have no names. */
function CallMoreMenu({
	value,
	onValueChange,
}: {
	value: string | undefined
	onValueChange: (deviceId: string) => void
}) {
	const { devices } = useAudioDevices()
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="outline" size="icon-sm" title="More" aria-label="More">
					<EllipsisIcon />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="top" className="w-72 max-w-[calc(100vw-2rem)]">
				<DropdownMenuLabel>Microphone</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
					{devices.map((device) => (
						<DropdownMenuRadioItem
							key={device.deviceId}
							value={device.deviceId}
							className="whitespace-normal wrap-anywhere"
						>
							<MicSelectorLabel device={device} />
						</DropdownMenuRadioItem>
					))}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

/** The header's Call button, shown when the agent's definition has voice enabled. */
export function VoiceCall({
	agentId,
	userId,
	agentName,
}: {
	agentId: string
	userId: string
	agentName: string
}) {
	const { state, startCall } = useVoiceCall()
	const agentSettings = useHareSettings()?.agent
	const live = isCallLive(state.phase)
	// During this agent's call the controls are in the dock.
	if (!agentSettings?.voiceEnabled || (live && state.target?.agentId === agentId)) return null
	const allowBargeIn = agentSettings.voiceInterruptOnSpeech ?? false
	const other = live ? state.target?.agentName : undefined
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={live}
			title={other ? `In a call with ${other}` : undefined}
			aria-label={other ? `Call unavailable: in a call with ${other}` : undefined}
			onClick={() => void startCall({ agentId, userId, agentName, allowBargeIn })}
		>
			<PhoneIcon data-icon="inline-start" />
			Call
		</Button>
	)
}
