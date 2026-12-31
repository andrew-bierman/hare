import type { UIMessage } from 'ai'
import type { ReactNode } from 'react'
import { vi } from 'vitest'
import { page } from 'vitest/browser'
import { Chat } from '@/components/chat'
import { ChatAttachmentPreviewDialog } from '@/components/chat-attachment-preview-dialog'
import { MessageFileAttachments } from '@/components/chat-attachments'
import { AgentTitleMenu, ConnectionStatusText } from '@/components/chat-header'
import { ChatActivityBlock } from '@/components/chat/chat-activity'
import { ActivityOrb } from '@/components/chat/activity-orb'
import { ChatEmptyState, ChatErrorAlert } from '@/components/chat/chat-banners'
import { ChatComposer, ChatQueuedMessages, ChatSlashMenu } from '@/components/chat/chat-composer'
import { ConnectErrorView } from '@/components/connect-error'
import { ChatMessage } from '@/components/chat/chat-message'
import { ChatPresenceRow } from '@/components/chat/chat-presence-row'
import { BackgroundRunRow, SubAgentRunRow } from '@/components/chat/chat-run-rows'
import { AgentPersona } from '@/components/persona/agent-persona'
import { ElicitationPrompts } from '@/components/elicitation-prompts'
import { PausedCodeRun } from '@/components/paused-code-run'
import { PostTurnErrorsNotice } from '@/components/post-turn-errors'
import { SiteHeader } from '@/components/site-header'
import { SidebarProvider } from '@/components/ui/sidebar'
import { ActiveCallBar, CallDock, useVoiceCall, VoiceCallProvider } from '@/components/voice-call'
import { ApiError } from '@/lib/api-client'
import { HareAgentProvider } from '@/lib/hare-chat'
import type { ApiRoute, Fixture } from '../fixture'
import {
	ISO_DATE,
	LONG_CODE,
	LONG_EMAIL,
	LONG_FILENAME,
	LONG_ID,
	LONG_MODEL,
	LONG_NAME,
	LONG_SENTENCE,
	LONG_TOOL,
	LONG_URL,
	LONG_WORD,
	SPACED_NAME,
	many,
} from '../hostile'
import {
	toolParts,
	userMessage,
	assistantMessage,
	taskMessage,
	run,
	background,
	prompts,
	chatStub,
	cancel,
	messageProps,
	noop,
	runsFor,
} from './chat-data'
import { type fake, resetFake } from './fakes'

const NOW = Date.parse(ISO_DATE)
const PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
const skills = many(8, (i) => ({
	slug: `skill-${i}-${LONG_WORD.slice(0, 39).toLowerCase()}`,
	command: `/skill-${i}-${LONG_WORD.slice(0, 39).toLowerCase()}`,
	title: SPACED_NAME,
	description: LONG_SENTENCE,
}))

const api: ApiRoute[] = [
	[/^POST .*connect-token/, { token: 't' }],
	[/^GET .*\/skills/, { skills: [] }],
	[/^GET .*\/definition/, { definition: { workflows: [{ name: 'w' }] } }],
]

/** The chat page's containers: the socket provider around a full-height column. */
function Live({ set, children }: { set?: Partial<typeof fake>; children: ReactNode }) {
	resetFake(set)
	return (
		<HareAgentProvider agentId="a" userId="u">
			{children}
		</HareAgentProvider>
	)
}
/** The column above the composer (chat.tsx). */
const Column = ({ children }: { children: ReactNode }) => (
	<div className="-m-4 mx-auto flex w-auto max-w-3xl flex-col gap-2 p-4">{children}</div>
)

function Composer({ input = '' }: { input?: string }) {
	return (
		<Column>
			<ChatComposer
				orgId="o"
				agentId="a"
				agentName={LONG_NAME}
				input={input}
				setInput={noop}
				clearInput={noop}
				connected
				busy
				isUploading={false}
				setIsUploading={noop}
				sendMessage={cancel}
				stop={noop}
				slashMatches={[]}
				activeSlashIndex={0}
				setSlashIndex={noop}
				setSlashDismissedInput={noop}
				applySlashSkill={noop}
				contextWindow={128_000}
				estimatedTokens={64_000}
				activeModelLabel={LONG_MODEL}
				charged={1234}
				compactAfterTokens={100_000}
			/>
		</Column>
	)
}

/** Stages files through the composer's own file input, as the file picker does. */
async function attach(names: string[]) {
	const input = await vi.waitFor(() => {
		const found = document.querySelector<HTMLInputElement>('input[type="file"]')
		if (!found) throw new Error('no file input')
		return found
	})
	const data = new DataTransfer()
	for (const name of names) data.items.add(new File(['x'], name, { type: 'text/plain' }))
	input.files = data.files
	input.dispatchEvent(new Event('change', { bubbles: true }))
}

const LOOK = { color: 'indigo' } as const

async function click(name: string | RegExp) {
	await page.getByRole('button', { name }).first().click()
}

function StartCall() {
	const { startCall } = useVoiceCall()
	return (
		<button
			type="button"
			onClick={() =>
				void startCall({ agentId: 'a', userId: 'u', agentName: LONG_NAME, look: LOOK })
			}
		>
			Start
		</button>
	)
}
function call(children: ReactNode) {
	return (
		<VoiceCallProvider>
			<StartCall />
			{children}
		</VoiceCallProvider>
	)
}
async function startCall() {
	vi.spyOn(navigator.mediaDevices, 'getUserMedia').mockResolvedValue(new MediaStream())
	vi.spyOn(navigator.mediaDevices, 'enumerateDevices').mockResolvedValue(
		many(3, (i) => ({
			deviceId: `mic${i}`,
			kind: 'audioinput',
			groupId: 'g',
			label: `${i} ${LONG_WORD} (0d8c:${LONG_ID.slice(0, 30)})`,
			toJSON: () => ({}),
		})),
	)
	await click('Start')
}

export const fixtures: Fixture[] = [
	{
		file: 'chat.tsx',
		render: () => (
			<Live
				set={{
					messages: [userMessage, assistantMessage, taskMessage],
					stub: chatStub,
					runs: [run('r1', 'running'), run('r2', 'error')],
				}}
			>
				<VoiceCallProvider>
					<div className="-m-4 flex h-svh flex-col">
						<Chat orgId="o" agentName={LONG_NAME} userId="chat-full" onPresence={() => {}} />
					</div>
				</VoiceCallProvider>
			</Live>
		),
		api,
		ready: `enterprise_server_${LONG_WORD}`,
	},
	{
		file: 'chat/chat-message.tsx',
		render: () => (
			<Live>
				<Column>
					<ChatMessage {...messageProps} message={userMessage} />
					<ChatMessage
						{...messageProps}
						message={assistantMessage}
						answeredBy={LONG_MODEL}
						charged={123456}
						onRetry={noop}
					/>
					<ChatMessage {...messageProps} message={taskMessage} />
					<ChatMessage {...messageProps} message={{ ...userMessage, id: 'q' }} queued />
				</Column>
			</Live>
		),
		api,
		ready: LONG_FILENAME,
	},
	{
		file: 'chat/chat-activity.tsx',
		render: () => (
			<Live>
				<Column>
					<ChatActivityBlock
						messageId="a1"
						totalParts={toolParts.length}
						entries={toolParts.map((part, index) => ({ part, index }))}
						streaming={false}
						onApprovalResponse={noop}
						getRunsForToolCall={runsFor}
						getAsyncRunsForToolCall={runsFor}
						onCancelAsyncTool={cancel}
					/>
				</Column>
			</Live>
		),
		api,
		act: async () => click('Show all details'),
		ready: LONG_URL,
	},
	{
		file: 'chat/chat-run-rows.tsx',
		render: () => (
			<Live>
				<Column>
					<section className="max-h-48 overflow-y-auto rounded-lg border">
						<SubAgentRunRow run={run('r1', 'running') as never} />
					</section>
					<SubAgentRunRow run={run('r2', 'error') as never} />
					<BackgroundRunRow run={background('b1', 'running')} onCancel={cancel} />
					<BackgroundRunRow run={background('b2', 'failed')} onCancel={cancel} />
				</Column>
			</Live>
		),
		api,
		ready: LONG_NAME,
	},
	{
		file: 'chat/chat-banners.tsx',
		render: () => (
			<Column>
				<ChatErrorAlert
					agentName={LONG_NAME}
					errorText={`Request failed for ${LONG_ID}`}
					rawMessage={LONG_URL}
					onRetry={noop}
				/>
				<ChatEmptyState
					agentName={LONG_NAME}
					description={LONG_SENTENCE}
					look={LOOK}
					state="idle"
					onSelectStarter={noop}
				/>
			</Column>
		),
		act: async () => click('Details'),
		ready: LONG_URL,
	},
	{
		file: 'chat/chat-composer.tsx',
		state: 'slash menu and queue',
		render: () => (
			<Column>
				<ChatQueuedMessages
					queuedMessages={many(4, (i) => ({ ...userMessage, id: `q${i}` }))}
					cancelling={false}
					onCancel={noop}
				/>
				<ChatSlashMenu
					matches={skills}
					activeIndex={0}
					onActiveIndexChange={noop}
					onSelect={noop}
				/>
			</Column>
		),
		ready: SPACED_NAME,
	},
	{
		file: 'chat/chat-composer.tsx',
		state: 'busy composer with long draft',
		render: () => <Composer input={`${LONG_URL} ${LONG_WORD}`} />,
		ready: LONG_WORD,
	},
	{
		file: 'chat-attachments.tsx',
		state: 'composer chip',
		render: () => <Composer />,
		act: () => attach([LONG_FILENAME, `second_${LONG_FILENAME}`]),
		ready: LONG_FILENAME,
	},
	{
		file: 'chat-attachments.tsx',
		state: 'message files',
		render: () => (
			<Column>
				<MessageFileAttachments
					messageId="m"
					alignEnd
					entries={[
						{ type: 'file', url: '/f/1', mediaType: 'application/pdf', filename: LONG_FILENAME },
						{ type: 'file', url: PIXEL, mediaType: 'image/png', filename: `img_${LONG_FILENAME}` },
						{ type: 'file', url: '/f/2', mediaType: 'audio/mpeg', filename: 'a.mp3' },
					].map((part, index) => ({ part: part as UIMessage['parts'][number], index }))}
				/>
			</Column>
		),
		ready: LONG_FILENAME,
	},
	{
		file: 'chat-attachment-preview-dialog.tsx',
		render: () => (
			<ChatAttachmentPreviewDialog
				open
				onOpenChange={noop}
				part={{ type: 'file', url: '/api/f', mediaType: 'text/plain', filename: LONG_FILENAME }}
			/>
		),
		api: [[/^GET \/api\/f/, `${LONG_URL} ${LONG_WORD}`]],
		ready: LONG_URL,
	},
	{
		file: 'chat-header.tsx',
		state: 'title menu open',
		render: () => (
			<Live>
				<SidebarProvider className="-m-4 block min-h-0 w-auto [--header-height:3rem]">
					<SiteHeader
						title={
							<AgentTitleMenu
								orgId="o"
								agentId="a"
								agentName={SPACED_NAME}
								triggerRef={{ current: null }}
								onPrepareDetails={() => {}}
								onOpenDetails={() => {}}
							/>
						}
					>
						<ConnectionStatusText />
					</SiteHeader>
				</SidebarProvider>
			</Live>
		),
		api,
		act: async () => click(new RegExp(SPACED_NAME)),
		ready: 'Search conversation',
	},
	{
		file: 'elicitation-prompts.tsx',
		render: () => (
			<Live set={{ stub: { getElicitations: prompts } }}>
				<div className="-m-4">
					<ElicitationPrompts />
				</div>
			</Live>
		),
		api,
		ready: `enterprise_server_${LONG_WORD}`,
	},
	{
		file: 'paused-code-run.tsx',
		render: () => (
			<Live
				set={{
					stub: {
						pendingExecutions: [
							{
								executionId: 'x',
								seq: 3,
								connector: LONG_TOOL,
								method: LONG_TOOL,
								args: { url: LONG_URL, code: LONG_CODE, id: LONG_ID, email: LONG_EMAIL },
							},
						],
					},
				}}
			>
				<Column>
					<PausedCodeRun executionId="x" />
				</Column>
			</Live>
		),
		api,
		ready: LONG_URL,
	},
	{
		file: 'post-turn-errors.tsx',
		render: () => (
			<Live
				set={{
					stub: {
						getPostTurnErrors: [
							{ kind: 'compaction', message: `Failed ${LONG_ID}`, createdAt: NOW },
							{ kind: 'push', message: `Failed ${LONG_URL}`, createdAt: NOW - 1 },
						],
					},
				}}
			>
				<div className="-m-4">
					<PostTurnErrorsNotice />
				</div>
			</Live>
		),
		api,
		act: async () => click('Details'),
		ready: LONG_ID,
	},
	{
		file: 'voice-call.tsx',
		state: 'bar away from chat',
		render: () => {
			resetFake({ voice: { status: 'speaking' } })
			return <div className="-m-4">{call(<ActiveCallBar />)}</div>
		},
		api,
		act: startCall,
		ready: { selector: '[aria-label="Active call"] [aria-label="Mute"]' },
	},
	{
		file: 'voice-call-controls.tsx',
		state: 'dock with microphone menu',
		render: () => {
			resetFake({
				voice: { status: 'speaking', interimTranscript: `${LONG_URL} ${LONG_WORD}` },
			})
			return (
				<Column>
					{call(<CallDock agentId="a" agentName={LONG_NAME} look={LOOK} onShowCall={() => {}} />)}
				</Column>
			)
		},
		api,
		act: async () => {
			await startCall()
			await click('More')
		},
		ready: { selector: '[role="menuitemradio"]' },
	},
	{
		file: 'chat/activity-orb.tsx',
		render: () => <ActivityOrb look={LOOK} state="thinking" />,
		ready: { selector: '[data-slot="activity-orb"]' },
	},
	{
		file: 'chat/chat-presence-row.tsx',
		render: () => (
			<Column>
				<ChatPresenceRow
					look={LOOK}
					agentName={LONG_NAME}
					presence={{ state: 'tool', activity: LONG_SENTENCE }}
					progress={{}}
					stopped={false}
					recovering={false}
					onStop={noop}
					onRetry={noop}
					retrying={false}
				/>
			</Column>
		),
		ready: LONG_SENTENCE,
	},
	{
		file: 'connect-error.tsx',
		state: 'out of credit',
		render: () => (
			<ConnectErrorView
				error={new ApiError('This organization is out of credit.', { status: 402 })}
				onRetry={noop}
			/>
		),
		ready: 'Out of credit',
	},
	{
		file: 'persona/agent-persona.tsx',
		render: () => <AgentPersona look={LOOK} state="tool" label={LONG_NAME} className="size-16" />,
		ready: { selector: `[aria-label*="${LONG_NAME}"]` },
	},
]
