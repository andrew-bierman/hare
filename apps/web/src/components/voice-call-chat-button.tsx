import { PhoneIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useHareSettings } from '@/lib/hare-chat'
import { isCallLive } from '@/lib/voice-call'
import { useVoiceCall } from './voice-call'

export default function VoiceCallChatButton({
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
