// The AI Elements in the compositions the chat gives them.
import type { UIMessage } from 'ai'
import type { ReactNode } from 'react'
import { vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import {
	InlineCitation,
	InlineCitationCard,
	InlineCitationCardBody,
	InlineCitationCardTrigger,
	InlineCitationSource,
} from '@/components/ai-elements/inline-citation'
import { MicSelectorLabel } from '@/components/ai-elements/mic-selector'
import { ChatActivityBlock, ChatToolPartCard } from '@/components/chat/chat-activity'
import { ChatEmptyState } from '@/components/chat/chat-banners'
import { ChatComposer, ChatQueuedMessages, ChatSlashMenu } from '@/components/chat/chat-composer'
import { ChatMessage, TaskResultCard } from '@/components/chat/chat-message'
import { type AgentToolRun, SubAgentRunRowView } from '@/components/chat/chat-run-rows'
import { MessageFileAttachments } from '@/components/chat-attachments'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { Fixture } from '../fixture'
import {
	LONG_CODE,
	LONG_FILENAME,
	LONG_ID,
	LONG_MODEL,
	LONG_NAME,
	LONG_SENTENCE,
	LONG_TOOL,
	LONG_URL,
	LONG_WORD,
	many,
	SPACED_NAME,
} from '../hostile'

async function find(selector: string, text?: string): Promise<HTMLElement> {
	return vi.waitFor(() => {
		const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
			(el) => !text || el.textContent.includes(text),
		)
		if (!found) throw new Error(`no ${selector} with ${text}`)
		return found
	})
}

const click = async (selector: string, text?: string) => userEvent.click(await find(selector, text))

const noRuns = () => []
const handlers = {
	onApprovalResponse: () => {},
	getRunsForToolCall: noRuns,
	getAsyncRunsForToolCall: noRuns,
	onCancelAsyncTool: async () => {},
}

type ToolPart = Extract<UIMessage['parts'][number], { toolCallId: string }>

const tool = (extra: Record<string, unknown>, id = 'call_1') =>
	({
		type: 'dynamic-tool',
		toolName: LONG_TOOL,
		toolCallId: id,
		state: 'output-available',
		input: { query: LONG_URL, id: LONG_ID, code: LONG_CODE },
		output: { url: LONG_URL, result: LONG_WORD, rows: many(20, (i) => `${i} ${LONG_SENTENCE}`) },
		...extra,
	}) as unknown as ToolPart

const card = (part: ToolPart) => () => <ChatToolPartCard part={part} {...handlers} />

const message = (role: UIMessage['role'], parts: unknown[]) =>
	({ id: `msg_${role}`, role, parts }) as UIMessage

const chatMessage = (value: UIMessage, extra?: Partial<Parameters<typeof ChatMessage>[0]>) => (
	<ChatMessage
		message={value}
		conversationId="agent"
		streaming={false}
		queued={false}
		{...handlers}
		{...extra}
	/>
)

const activity = (parts: unknown[]) => (
	<ChatActivityBlock
		messageId="msg"
		totalParts={parts.length}
		entries={parts.map((part, index) => ({ part: part as ToolPart, index }))}
		streaming={false}
		{...handlers}
	/>
)

const reasoningPart = {
	type: 'reasoning',
	text: `${LONG_SENTENCE}\n\n\`${LONG_ID}\`\n\n- ${LONG_WORD}\n\n> ${LONG_WORD}`,
}

const PIXEL = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120"/></svg>')}`

const files = (parts: Array<{ filename: string; mediaType: string }>, alignEnd: boolean) => (
	<MessageFileAttachments
		messageId="msg"
		alignEnd={alignEnd}
		entries={parts.map((part, index) => ({
			index,
			part: {
				type: 'file',
				url: part.mediaType === 'image/png' ? PIXEL : `/api/v1/files/${index}`,
				...part,
			},
		}))}
	/>
)

function Composer({ input = '', children }: { input?: string; children?: ReactNode }) {
	return (
		<div className="flex flex-col gap-2">
			{children}
			<ChatComposer
				orgId="o"
				agentId="a"
				agentName={LONG_NAME}
				input={input}
				setInput={() => {}}
				clearInput={() => {}}
				connected
				busy
				isUploading={false}
				setIsUploading={() => {}}
				sendMessage={async () => {}}
				stop={() => {}}
				slashMatches={[]}
				activeSlashIndex={0}
				setSlashIndex={() => {}}
				setSlashDismissedInput={() => {}}
				applySlashSkill={() => {}}
				contextWindow={1_048_576}
				estimatedTokens={1_048_576}
				activeModelLabel={LONG_MODEL}
				charged={123_456_789}
				compactAfterTokens={900_000}
			/>
		</div>
	)
}

const citation = () => (
	<p>
		{SPACED_NAME}
		<InlineCitation>
			<InlineCitationCard defaultOpen>
				<InlineCitationCardTrigger sources={[LONG_URL]} />
				<InlineCitationCardBody>
					<div className="p-3">
						<InlineCitationSource title={LONG_SENTENCE} url={LONG_URL} />
					</div>
				</InlineCitationCardBody>
			</InlineCitationCard>
		</InlineCitation>
	</p>
)

const LOOK = { color: 'indigo' } as const

export const fixtures: Fixture[] = [
	{
		file: 'ai-elements/attachments.tsx',
		render: () =>
			files(
				[
					...many(6, (i) => ({
						filename: `${i}_${LONG_FILENAME}`,
						mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
					})),
					{ filename: LONG_FILENAME, mediaType: 'image/png' },
				],
				true,
			),
		ready: LONG_FILENAME,
	},
	{
		file: 'ai-elements/audio-player.tsx',
		render: () => files([{ filename: LONG_FILENAME, mediaType: 'audio/mpeg' }], false),
		ready: { selector: 'audio' },
	},
	{
		file: 'ai-elements/chain-of-thought.tsx',
		render: () =>
			activity([
				reasoningPart,
				tool({ title: LONG_SENTENCE }, 'call_1'),
				tool({ state: 'output-error', errorText: LONG_WORD, output: undefined }, 'call_2'),
				{ type: 'data-agent-progress', data: { phase: LONG_WORD, message: LONG_URL } },
			]),
		act: () => click('button'),
		ready: LONG_URL,
	},
	{
		file: 'ai-elements/reasoning.tsx',
		render: () => activity([reasoningPart, { ...reasoningPart }]),
		act: async () => {
			await click('button')
			await click('button', 'Thought for')
		},
		ready: LONG_ID,
	},
	{
		file: 'ai-elements/tool.tsx',
		render: card(tool({ title: LONG_SENTENCE })),
		act: () => click('button'),
		ready: 'Parameters',
	},
	{
		file: 'ai-elements/code-block.tsx',
		// A short tool name, so the header's own truncation stays with tool.tsx.
		render: card(
			tool({ toolName: 'fetch', state: 'output-error', output: undefined, errorText: LONG_CODE }),
		),
		act: () => click('button'),
		ready: 'Parameters',
	},
	{
		file: 'ai-elements/confirmation.tsx',
		render: card(
			tool({
				toolName: 'fetch',
				state: 'approval-requested',
				output: undefined,
				approval: { id: 'approval' },
				input: { url: LONG_URL },
			}),
		),
		ready: 'Can I',
	},
	{
		file: 'ai-elements/context.tsx',
		render: () => <Composer />,
		act: async () => userEvent.hover(await find('[data-context-tone]')),
		ready: LONG_MODEL,
	},
	{
		file: 'ai-elements/conversation.tsx',
		render: () => <ChatEmptyState
 agentName={LONG_NAME}
 description={LONG_SENTENCE}
 look={LOOK}
 state="idle"
 onSelectStarter={() => {}}
 />,
		ready: LONG_NAME,
	},
	{
		file: 'ai-elements/suggestion.tsx',
		render: () => <ChatEmptyState
 agentName={SPACED_NAME}
 description={LONG_SENTENCE}
 look={LOOK}
 state="idle"
 onSelectStarter={() => {}}
 />,
		ready: 'What tools do you have?',
	},
	{
		file: 'ai-elements/inline-citation.tsx',
		render: citation,
		ready: { selector: '[data-slot="hover-card-content"] a' },
	},
	{
		file: 'ai-elements/sources.tsx',
		render: () =>
			chatMessage(
				message('assistant', [
					{ type: 'text', text: 'Sources below.' },
					...many(8, (i) => ({
						type: 'source-url',
						sourceId: `s${i}`,
						url: `${LONG_URL}&n=${i}`,
						title: i % 2 ? LONG_SENTENCE : LONG_WORD,
					})),
				]),
			),
		act: () => click('button', 'Used 8 sources'),
		ready: LONG_WORD,
	},
	{
		file: 'ai-elements/message.tsx',
		render: () => (
			<div className="flex flex-col gap-4">
				{chatMessage(message('user', [{ type: 'text', text: `${LONG_URL} ${LONG_WORD}` }]))}
				{chatMessage(
					message('assistant', [
						{
							type: 'text',
							text: `## ${LONG_WORD}\n\n${LONG_URL}\n\n[${LONG_ID}](${LONG_URL})\n\n\`${LONG_ID}\`\n\n\`\`\`js\n${LONG_CODE}\n\`\`\`\n\n| ${LONG_NAME} | value |\n| - | - |\n| ${LONG_ID} | 1 |`,
						},
					]),
					{ answeredBy: LONG_MODEL, charged: 123_456_789, time: 0, onRetry: () => {} },
				)}
			</div>
		),
		ready: LONG_MODEL,
	},
	{
		file: 'ai-elements/task.tsx',
		render: () => (
			<div className="flex flex-col gap-3">
				<section className="max-h-48 overflow-y-auto rounded-lg border">
					<SubAgentRunRowView
						run={
							{
								runId: 'run',
								agentType: 'agent',
								status: 'running',
								display: { name: LONG_NAME },
								parts: [],
								summary: LONG_SENTENCE,
								inputPreview: LONG_URL,
								progress: { fraction: 0.5, phase: LONG_WORD, message: LONG_ID },
								milestones: many(5, (i) => ({ sequence: i, name: `${i} ${SPACED_NAME}` })),
							} as unknown as AgentToolRun
						}
						onStop={() => {}}
					/>
				</section>
				<TaskResultCard
					id="task"
					task={{ name: LONG_NAME, status: 'error' }}
					text={`Background task failed:\n\n${LONG_SENTENCE} ${LONG_ID}`}
				/>
			</div>
		),
		ready: LONG_NAME,
	},
	{
		file: 'ai-elements/queue.tsx',
		render: () => (
			<ChatQueuedMessages
				queuedMessages={many(12, (i) => ({
					...message('user', [{ type: 'text', text: `${i} ${LONG_WORD} ${LONG_SENTENCE}` }]),
					id: `q${i}`,
				}))}
				cancelling={false}
				onCancel={() => {}}
			/>
		),
		ready: LONG_WORD,
	},
	{
		file: 'ai-elements/prompt-input.tsx',
		render: () => (
			<Composer input={`${LONG_SENTENCE} ${LONG_ID}`}>
				<ChatSlashMenu
					matches={many(8, (i) => ({
						slug: `skill-${i}`,
						// saved skills cap slugs at 48 characters and titles at 80
						command: `/quarterly-finance-consolidation-report-draft-${i}`,
						title: SPACED_NAME.slice(0, 80),
						description: LONG_SENTENCE.slice(0, 200),
					}))}
					activeIndex={0}
					onActiveIndexChange={() => {}}
					onSelect={() => {}}
				/>
			</Composer>
		),
		act: async () => {
			const input = await find('input[type="file"]')
			await userEvent.upload(input, new File(['text'], LONG_FILENAME, { type: 'text/plain' }))
		},
		ready: LONG_FILENAME,
	},
	{
		file: 'ai-elements/mic-selector.tsx',
		render: () => (
			<DropdownMenu defaultOpen>
				<DropdownMenuTrigger>More</DropdownMenuTrigger>
				<DropdownMenuContent align="end" side="top" className="w-72 max-w-[calc(100vw-2rem)]">
					<DropdownMenuLabel>Microphone</DropdownMenuLabel>
					<DropdownMenuRadioGroup value="0">
						{many(20, (i) => (
							<DropdownMenuRadioItem
								key={i}
								value={String(i)}
								className="whitespace-normal wrap-anywhere"
							>
								<MicSelectorLabel
									device={{ label: `${LONG_WORD} ${i} (046d:0825)` } as MediaDeviceInfo}
								/>
							</DropdownMenuRadioItem>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		),
		ready: LONG_WORD,
	},
]
