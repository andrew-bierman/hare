import { useMatchRoute } from '@tanstack/react-router'
import { lazy, Suspense } from 'react'
import { isCallLive } from '@/lib/voice-call'
import { useVoiceCall } from './voice-call'

export const loadVoiceCallLiveUi = () => import('./voice-call-live-ui')
export const loadVoiceCallChatButton = () => import('./voice-call-chat-button')

const LazyActiveCallBarLive = lazy(() =>
	loadVoiceCallLiveUi().then((m) => ({ default: m.ActiveCallBarLive })),
)
const LazyCallDockLive = lazy(() =>
	loadVoiceCallLiveUi().then((m) => ({ default: m.CallDockLive })),
)
const LazyVoiceCallChatButton = lazy(loadVoiceCallChatButton)

/** Compact persistent bar shown across the app while a call is live outside its chat route. */
export function ActiveCallBar() {
	const { state } = useVoiceCall()
	const matchRoute = useMatchRoute()

	if (!isCallLive(state.phase) || !state.target) return null
	const onCallChat = Boolean(
		matchRoute({ to: '/chat/$agentId', params: { agentId: state.target.agentId } }),
	)
	if (onCallChat) return null

	return (
		<Suspense fallback={null}>
			<LazyActiveCallBarLive />
		</Suspense>
	)
}

/** The call on its own chat: state, live caption and controls, above the composer. */
export function CallDock({ agentId, agentName }: { agentId: string; agentName: string }) {
	const { state } = useVoiceCall()
	if (!isCallLive(state.phase) || state.target?.agentId !== agentId) return null
	return (
		<Suspense fallback={null}>
			<LazyCallDockLive agentId={agentId} agentName={agentName} />
		</Suspense>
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
	const { state } = useVoiceCall()
	if (isCallLive(state.phase) && state.target?.agentId === agentId) return null
	return (
		<Suspense fallback={null}>
			<LazyVoiceCallChatButton agentId={agentId} userId={userId} agentName={agentName} />
		</Suspense>
	)
}
