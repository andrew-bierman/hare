import type { PersonaLook } from '@hare/definition'
import { TriangleAlertIcon, WifiOffIcon } from 'lucide-react'
import { Suggestion, Suggestions } from '@/components/ai-elements/suggestion'
import { AgentPersona } from '@/components/persona/agent-persona'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import type { ConnectionStatus } from '@/lib/chat-view'
import type { PersonaState } from '@/lib/presence'

const STARTER_SUGGESTIONS = [
	'What can you help me with?',
	'Help me plan my day',
	'Help me write a message',
] as const

export function ChatConnectionBanner({ connection }: { connection: ConnectionStatus }) {
	if (connection !== 'reconnecting' && connection !== 'offline') return null
	return (
		<div className="mx-auto w-full max-w-3xl px-4 pt-3">
			<Alert>
				{connection === 'reconnecting' ? <Spinner /> : <WifiOffIcon />}
				<AlertTitle>{connection === 'offline' ? 'You are offline' : 'Reconnecting…'}</AlertTitle>
				<AlertDescription>
					{connection === 'offline'
						? 'Showing your last messages. Reconnection will resume when you are back online.'
						: 'Showing your last messages while reconnecting to the agent.'}
				</AlertDescription>
			</Alert>
		</div>
	)
}

export function ChatErrorAlert({
	agentName,
	errorText,
	rawMessage,
	onRetry,
}: {
	agentName: string
	errorText: string
	rawMessage: string
	onRetry: () => void
}) {
	return (
		<Alert variant="destructive">
			<TriangleAlertIcon />
			<AlertTitle>{agentName} could not answer</AlertTitle>
			<AlertDescription>
				<p>{errorText}</p>
				{rawMessage.trim() !== '' && rawMessage !== errorText && (
					<Collapsible>
						<CollapsibleTrigger asChild>
							<Button size="xs" variant="link" className="px-0">
								Details
							</Button>
						</CollapsibleTrigger>
						<CollapsibleContent>
							<p className="font-mono text-xs wrap-anywhere">{rawMessage}</p>
						</CollapsibleContent>
					</Collapsible>
				)}
			</AlertDescription>
			<AlertAction>
				<Button size="xs" variant="outline" onClick={onRetry}>
					Retry
				</Button>
			</AlertAction>
		</Alert>
	)
}

/** A new conversation: the agent says hello, and three ways to begin. */
export function ChatEmptyState({
	agentName,
	description,
	look,
	state,
	onSelectStarter,
}: {
	agentName: string
	description: string
	look: PersonaLook
	state: PersonaState
	onSelectStarter: (text: string) => void
}) {
	return (
		// The conversation's content box has no fixed height, so the state takes its own.
		<div className="flex min-h-[55vh] flex-col items-center justify-center gap-8 text-center">
			<div className="flex w-full min-w-0 flex-col items-center gap-5">
				<AgentPersona look={look} state={state} label={agentName} animated className="size-36" />
				<div className="flex w-full min-w-0 flex-col gap-2">
					<h2 className="wrap-anywhere text-balance font-semibold text-2xl tracking-tight">
						Hi, I'm {agentName}
					</h2>
					<p className="mx-auto w-full max-w-sm text-balance text-muted-foreground wrap-anywhere">
						{description || 'Ask me anything, or pick a place to start.'}
					</p>
				</div>
			</div>
			<Suggestions className="w-full flex-wrap justify-center px-4">
				{STARTER_SUGGESTIONS.map((suggestion) => (
					<Suggestion key={suggestion} suggestion={suggestion} onClick={onSelectStarter} />
				))}
			</Suggestions>
		</div>
	)
}
