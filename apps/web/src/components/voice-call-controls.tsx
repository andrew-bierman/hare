import { Link, useMatchRoute } from '@tanstack/react-router'
import type { PersonaLook } from '@hare/definition'
import {
	EllipsisIcon,
	MessageSquareTextIcon,
	MicIcon,
	MicOffIcon,
	PhoneIcon,
	PhoneOffIcon,
} from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { MicSelectorLabel, useAudioDevices } from '@/components/ai-elements/mic-selector'
import { AgentPersona } from '@/components/persona/agent-persona'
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
	type ActiveCallTarget,
	callPresence,
	callStatusLabel,
	formatCallDuration,
	isCallLive,
} from '@/lib/voice-call'
import type { Presence } from '@/lib/presence'
import { cn } from '@/lib/utils'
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

/** What the call is doing, for the strip, the dock and the stage. */
function useCallView(agentName: string) {
	const call = useVoiceCall()
	const { state, voice } = call
	const label = callStatusLabel({
		phase: state.phase,
		status: voice.status,
		muted: voice.isMuted,
		agentName,
	})
	return { ...call, label, inCall: state.phase === 'in-call' }
}

function MuteButton({ className }: { className?: string }) {
	const { voice, toggleMute } = useVoiceCall()
	const label = voice.isMuted ? 'Unmute' : 'Mute'
	return (
		<Button
			variant={voice.isMuted ? 'default' : 'secondary'}
			size="icon"
			className={cn('rounded-full', className)}
			onClick={toggleMute}
			title={label}
			aria-label={label}
			aria-pressed={voice.isMuted}
		>
			{voice.isMuted ? <MicOffIcon /> : <MicIcon />}
		</Button>
	)
}

function EndButton({ className }: { className?: string }) {
	const { endCall } = useVoiceCall()
	return (
		<Button
			variant="destructive"
			size="icon"
			className={cn('rounded-full', className)}
			onClick={endCall}
			title="End call"
			aria-label="End"
		>
			<PhoneOffIcon />
		</Button>
	)
}

/** The strip shown across the app while a call is live away from its chat. */
export function ActiveCallBar() {
	const { state } = useVoiceCall()
	const matchRoute = useMatchRoute()
	if (!isCallLive(state.phase) || !state.target) return null
	const onCallChat = Boolean(
		matchRoute({ to: '/chat/$agentId', params: { agentId: state.target.agentId } }),
	)
	if (onCallChat) return null
	return <CallStrip target={state.target} />
}

function CallStrip({ target }: { target: ActiveCallTarget }) {
	const { state, voice, label, inCall } = useCallView(target.agentName)
	const presence = callPresence({ phase: state.phase, voice })
	return (
		<div
			role="region"
			aria-label="Active call"
			className="sticky top-0 z-30 flex items-center gap-2 border-b bg-background px-3 py-2"
		>
			<Link
				to="/chat/$agentId"
				params={{ agentId: target.agentId }}
				className="flex min-w-0 flex-1 items-center gap-3 rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
			>
				<AgentPersona look={target.look} state={presence.state} className="size-8" />
				<span className="flex min-w-0 flex-col leading-tight">
					<span className="truncate font-medium text-sm" title={target.agentName}>
						{target.agentName}
					</span>
					<span className="truncate text-muted-foreground text-xs" title={label}>
						{label}
					</span>
				</span>
			</Link>
			{inCall && <MuteButton />}
			<EndButton />
		</div>
	)
}

function CallMoreMenu({
	value,
	onValueChange,
	className = 'size-12',
}: {
	className?: string
	value: string | undefined
	onValueChange: (deviceId: string) => void
}) {
	const { devices } = useAudioDevices()
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="secondary"
					size="icon"
					className={cn('rounded-full', className)}
					title="More"
					aria-label="More"
				>
					<EllipsisIcon />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="top" className="w-72 max-w-[calc(100vw-2rem)]">
				<DropdownMenuLabel>Microphone</DropdownMenuLabel>
				<DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
					{devices.length === 0 ? (
						<DropdownMenuRadioItem value={value ?? ''} className="whitespace-normal wrap-anywhere">
							Default microphone
						</DropdownMenuRadioItem>
					) : (
						devices.map((device) => (
							<DropdownMenuRadioItem
								key={device.deviceId}
								value={device.deviceId}
								className="whitespace-normal wrap-anywhere"
							>
								<MicSelectorLabel device={device} />
							</DropdownMenuRadioItem>
						))
					)}
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

/** The call as the whole screen: the persona, what it is doing, and the three things you can do. */
export function CallStage({
	look,
	agentName,
	presence,
	onShowTranscript,
}: {
	look: PersonaLook
	agentName: string
	presence: Presence
	onShowTranscript: () => void
}) {
	const { state, voice, setMicDeviceId, interrupt, label, inCall } = useCallView(agentName)
	const elapsed = useCallElapsed(state.startedAt)
	const speaking = inCall && voice.status === 'speaking'
	const needsOk = presence.state === 'approval'
	const words = needsOk
		? `Can I ${presence.activity}?`
		: presence.state === 'tool'
			? `${presence.activity}…`
			: label
	const persona = (
		<AgentPersona
			look={look}
			state={presence.state}
			animated
			live
			className="size-48 @sm:size-64"
			label={agentName}
		/>
	)
	return (
		<div
			role="region"
			aria-label="Call"
			className="@container flex min-h-0 flex-1 flex-col items-center gap-6 overflow-y-auto p-6"
		>
			<div className="flex flex-1 flex-col items-center justify-center gap-8 text-center">
				{/* The button lies over the persona, so speaking never remounts its animation. */}
				<div className="relative">
					{persona}
					{speaking && (
						<button
							type="button"
							onClick={interrupt}
							className="absolute inset-0 rounded-full outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
							aria-label="Interrupt"
						/>
					)}
				</div>
				<div className="flex min-h-28 flex-col items-center gap-2">
					<p
						role="status"
						className="max-w-full text-balance font-medium text-xl tracking-tight wrap-anywhere"
					>
						{words}
					</p>
					{speaking ? (
						<p className="text-muted-foreground text-sm">Tap to interrupt</p>
					) : (
						inCall &&
						voice.interimTranscript && (
							<p className="line-clamp-3 max-w-md text-balance text-muted-foreground wrap-anywhere">
								{voice.interimTranscript}
							</p>
						)
					)}
					{needsOk && (
						<Button onClick={onShowTranscript} className="mt-1 rounded-full">
							Review and answer
						</Button>
					)}
				</div>
			</div>
			<div className="flex max-w-full flex-wrap items-center justify-center gap-3">
				{inCall && <MuteButton className="size-12" />}
				<EndButton className="size-12" />
				<Button
					variant="secondary"
					size="icon"
					className="size-12 rounded-full"
					onClick={onShowTranscript}
					title="Show messages"
					aria-label="Show messages"
				>
					<MessageSquareTextIcon />
				</Button>
				{/* Mounted once capture runs: before permission the browser lists devices without names. */}
				{inCall && (
					<CallMoreMenu value={voice.activeMic?.deviceId} onValueChange={setMicDeviceId} />
				)}
			</div>
			{elapsed && <p className="text-muted-foreground text-xs tabular-nums">{elapsed}</p>}
		</div>
	)
}

/** The call while its messages are on screen: one row above the composer. */
export function CallDock({
	agentId,
	agentName,
	look,
	onShowCall,
}: {
	agentId: string
	agentName: string
	look: PersonaLook
	onShowCall: () => void
}) {
	const { state, voice, setMicDeviceId, label, inCall } = useCallView(agentName)
	if (!isCallLive(state.phase) || state.target?.agentId !== agentId) return null
	const presence = callPresence({ phase: state.phase, voice })
	return (
		<div className="flex items-center gap-2 rounded-full border bg-card py-1.5 pr-1.5 pl-2">
			<button
				type="button"
				onClick={onShowCall}
				className="flex min-w-0 flex-1 items-center gap-3 rounded-full text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
				aria-label="Back to call"
			>
				<AgentPersona look={look} state={presence.state} className="size-8" />
				<span className="truncate font-medium">{label}</span>
			</button>
			{inCall && <MuteButton />}
			{inCall && (
				<CallMoreMenu
					value={voice.activeMic?.deviceId}
					onValueChange={setMicDeviceId}
					className="size-9"
				/>
			)}
			<EndButton />
		</div>
	)
}

/** The header's call button, shown when the agent's definition has voice enabled. */
export function VoiceCall({
	agentId,
	userId,
	agentName,
	look,
}: {
	agentId: string
	userId: string
	agentName: string
	look: PersonaLook
}) {
	const { state, startCall } = useVoiceCall()
	const agentSettings = useHareSettings()?.agent
	const live = isCallLive(state.phase)
	// During this agent's call the controls are on the stage.
	if (!agentSettings?.voiceEnabled || (live && state.target?.agentId === agentId)) return null
	const allowBargeIn = agentSettings.voiceInterruptOnSpeech ?? false
	const other = live ? state.target?.agentName : undefined
	return (
		<Button
			variant="ghost"
			size="icon"
			className="touch-target"
			disabled={live}
			title={other ? `In a call with ${other}` : `Call ${agentName}`}
			aria-label={other ? `Call unavailable: in a call with ${other}` : 'Call'}
			onClick={() => void startCall({ agentId, userId, agentName, look, allowBargeIn })}
		>
			<PhoneIcon />
		</Button>
	)
}
