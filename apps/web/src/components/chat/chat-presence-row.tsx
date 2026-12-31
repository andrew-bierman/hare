// The one thing that says the agent is at work: an activity orb under the thread, with one plain line. It
// stays put from send to reply, so nothing stacks and nothing jumps. Nothing else there moves.
import type { PersonaLook } from '@hare/definition'
import { useEffect, useState } from 'react'
import { ActivityOrb } from '@/components/chat/activity-orb'
import { AgentPersona } from '@/components/persona/agent-persona'
import { Button } from '@/components/ui/button'
import { type Presence, presenceStatusText, type Wait } from '@/lib/presence'

/** Silence before the wait is called long, and before the member is offered a way out. */
const SLOW_AFTER_MS = 12_000
const STUCK_AFTER_MS = 45_000

/** How long nothing new has arrived while the agent is busy. `progress` changes whenever something does. */
function useWait({ waiting, progress }: { waiting: boolean; progress: object }): Wait {
	const [wait, setWait] = useState<{ progress: object; level: Wait }>({
		progress,
		level: 'normal',
	})
	useEffect(() => {
		if (!waiting) return
		setWait({ progress, level: 'normal' })
		const slow = window.setTimeout(() => setWait({ progress, level: 'slow' }), SLOW_AFTER_MS)
		const stuck = window.setTimeout(() => setWait({ progress, level: 'stuck' }), STUCK_AFTER_MS)
		return () => {
			window.clearTimeout(slow)
			window.clearTimeout(stuck)
		}
	}, [waiting, progress])
	return waiting && wait.progress === progress ? wait.level : 'normal'
}

export function ChatPresenceRow({
	look,
	agentName,
	presence,
	progress,
	stopped,
	recovering,
	onStop,
	onRetry,
	retrying,
}: {
	look: PersonaLook
	agentName: string
	presence: Presence
	progress: object
	/** The member stopped the reply to their last message. */
	stopped: boolean
	recovering: boolean
	onStop: () => void
	onRetry: () => void
	/** A retry is already on its way. */
	retrying: boolean
}) {
	const waiting = presence.state === 'thinking' || presence.state === 'tool'
	const wait = useWait({ waiting, progress })
	const text = presenceStatusText({ presence, wait, stopped, recovering })
	const working = !stopped && (waiting || presence.state === 'speaking')
	// At rest the header already shows the persona, and a failure has its own box with a way to retry:
	// the thread has one only while there is news it alone can tell.
	const quiet =
		presence.state === 'idle' || presence.state === 'asleep' || presence.state === 'error'
	if (!stopped && quiet) return null
	return (
		<div className="flex min-h-10 items-center gap-3 text-muted-foreground text-sm">
			{working && <ActivityOrb look={look} state={presence.state} />}
			{presence.state === 'approval' && (
				<AgentPersona look={look} state="approval" label={agentName} className="size-9" />
			)}
			{text && <span className="min-w-0 wrap-anywhere">{text}</span>}
			{wait === 'stuck' && !stopped && (
				<Button size="sm" variant="ghost" onClick={onStop}>
					Stop
				</Button>
			)}
			{((wait === 'stuck' && presence.state !== 'tool') || stopped) && (
				<Button size="sm" variant="outline" onClick={onRetry} disabled={retrying}>
					Try again
				</Button>
			)}
		</div>
	)
}
