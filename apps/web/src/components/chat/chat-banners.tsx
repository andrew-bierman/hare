import { MessageSquareIcon, TriangleAlertIcon, WifiOffIcon } from 'lucide-react'
import { Suggestion, Suggestions } from '@/components/ai-elements/suggestion'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import type { ConnectionStatus } from '@/lib/chat-view'

const STARTER_SUGGESTIONS = [
	'What can you help me with?',
	'Summarize what you know',
	'What tools do you have?',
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
				{rawMessage !== errorText && (
					<Collapsible>
						<CollapsibleTrigger asChild>
							<Button size="xs" variant="link" className="px-0">
								Details
							</Button>
						</CollapsibleTrigger>
						<CollapsibleContent>
							<p className="break-words">{rawMessage}</p>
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

export function ChatEmptyState({
	agentName,
	onSelectStarter,
}: {
	agentName: string
	onSelectStarter: (text: string) => void
}) {
	return (
		<Empty>
			<EmptyHeader>
				<EmptyMedia variant="icon">
					<MessageSquareIcon />
				</EmptyMedia>
				<EmptyTitle>Start talking to {agentName}</EmptyTitle>
				<EmptyDescription>Type a message below or pick a starter.</EmptyDescription>
			</EmptyHeader>
			<Suggestions className="w-full flex-wrap justify-center pt-2">
				{STARTER_SUGGESTIONS.map((suggestion) => (
					<Suggestion key={suggestion} suggestion={suggestion} onClick={onSelectStarter} />
				))}
			</Suggestions>
		</Empty>
	)
}
