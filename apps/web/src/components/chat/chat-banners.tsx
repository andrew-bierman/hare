import {
	CheckIcon,
	CopyIcon,
	MessageSquareIcon,
	TriangleAlertIcon,
	WifiOffIcon,
} from 'lucide-react'
import { memo } from 'react'
import { ConversationEmptyState } from '@/components/ai-elements/conversation'
import { Suggestion, Suggestions } from '@/components/ai-elements/suggestion'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import type { ConnectionStatus } from '@/lib/chat-view'
import { formatChatErrorDetails } from '@/lib/ops-triage-ux'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

const STARTER_SUGGESTIONS = [
	'What can you help me with?',
	'Summarize what you know',
	'What tools do you have?',
] as const

export const ChatConnectionBanner = memo(function ChatConnectionBanner({
	connection,
}: {
	connection: ConnectionStatus
}) {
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
})

export const ChatErrorAlert = memo(function ChatErrorAlert({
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
	const { copied, copy } = useCopyFeedback()
	const handleCopy = () => {
		void copy(formatChatErrorDetails({ agentName, errorText, rawMessage }), {
			errorMessage: 'Could not copy error details.',
		})
	}
	return (
		<Alert
			variant="destructive"
			className="has-data-[slot=alert-action]:pr-24 sm:has-data-[slot=alert-action]:pr-36"
		>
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
			<AlertAction className="flex items-center gap-1.5">
				<Button
					type="button"
					size="xs"
					variant="ghost"
					aria-label="Copy error"
					onClick={handleCopy}
				>
					{copied === true ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
					<span className="sr-only sm:not-sr-only">{copied === true ? 'Copied' : 'Copy'}</span>
				</Button>
				<Button size="xs" variant="outline" onClick={onRetry}>
					Retry
				</Button>
			</AlertAction>
		</Alert>
	)
})

export const ChatEmptyState = memo(function ChatEmptyState({
	agentName,
	onSelectStarter,
}: {
	agentName: string
	onSelectStarter: (text: string) => void
}) {
	return (
		// The conversation's content box has no fixed height, so the state takes its own.
		<div className="flex min-h-[40vh] flex-col items-center justify-center gap-4">
			<ConversationEmptyState
				className="size-auto p-0"
				icon={<MessageSquareIcon className="size-8" />}
				title={`Start talking to ${agentName}`}
				description="Type a message below or pick a starter."
			/>
			<Suggestions className="w-full flex-wrap justify-center px-4">
				{STARTER_SUGGESTIONS.map((suggestion) => (
					<Suggestion key={suggestion} suggestion={suggestion} onClick={onSelectStarter} />
				))}
			</Suggestions>
		</div>
	)
})
