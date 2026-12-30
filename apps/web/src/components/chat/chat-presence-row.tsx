// The one thing that says the agent is at work: its persona under the thread, with a few plain words. It
// stays put from send to reply, so nothing stacks and nothing jumps.
import type { PersonaLook } from '@hare/definition'
import { useEffect, useState } from 'react'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { AgentPersona } from '@/components/persona/agent-persona'
import { Button } from '@/components/ui/button'
import type { Presence } from '@/lib/presence'

/** Silence before the wait is called long, and before the member is offered a way out. */
const SLOW_AFTER_MS = 12_000
const STUCK_AFTER_MS = 45_000

type Wait = 'normal' | 'slow' | 'stuck'

/** How long nothing new has arrived while the agent is busy. `progress` changes whenever something does. */
function useWait({ waiting, progress }: { waiting: boolean; progress: string }): Wait {
	const [wait, setWait] = useState<{ progress: string; level: Wait }>({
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

function statusText({
	presence,
	wait,
	stopped,
	recovering,
}: {
	presence: Presence
	wait: Wait
	stopped: boolean
	recovering: boolean
}): string | null {
	if (stopped) return 'Stopped'
	if (presence.state === 'approval') return 'Waiting for your OK'
	if (recovering) return 'Picking up where it left off…'
	if (wait === 'stuck') return 'Still nothing. You can keep waiting or try again.'
	if (wait === 'slow') return 'This is taking longer than usual…'
	if (presence.state === 'thinking') return 'Thinking…'
	if (presence.state === 'tool') return `${presence.activity}…`
	return null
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
}: {
	look: PersonaLook
	agentName: string
	presence: Presence
	progress: string
	/** The member stopped the reply to their last message. */
	stopped: boolean
	recovering: boolean
	onStop: () => void
	onRetry: () => void
}) {
	const waiting = presence.state === 'thinking' || presence.state === 'tool'
	const wait = useWait({ waiting, progress })
	const text = statusText({ presence, wait, stopped, recovering })
	// At rest the header already shows the character, and a failure has its own box with a way to retry:
	// the thread has one only while there is news it alone can tell.
	const quiet =
		presence.state === 'idle' || presence.state === 'asleep' || presence.state === 'error'
	if (!stopped && quiet) return null
	return (
		<div className="flex min-h-10 items-center gap-3 text-muted-foreground text-sm">
			<AgentPersona look={look} state={presence.state} label={agentName} className="size-9" />
			{text &&
				(waiting && wait !== 'stuck' ? (
					<Shimmer duration={1.8}>{text}</Shimmer>
				) : (
					<span>{text}</span>
				))}
			{wait === 'stuck' && !stopped && (
				<Button size="sm" variant="ghost" onClick={onStop}>
					Stop
				</Button>
			)}
			{(wait === 'stuck' || stopped) && (
				<Button size="sm" variant="outline" onClick={onRetry}>
					Try again
				</Button>
			)}
		</div>
	)
}
