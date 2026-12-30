import type { SpendGateDecision } from '@hare/data'
import { byokLiveApi } from '@hare/definition'
import { speakable, streamTurnText, type TurnOrigin } from '@hare/kit'
import type { Connection } from 'agents'
import { asSchema, type ToolSet, type UIMessage } from 'ai'
import { type ByokLeg, vendorModelId } from './byok'
import type { CallMeter, Loaded } from './hare-chat-helpers'
import {
	DELEGATE_TOOL_NAME,
	type LiveSocketConnect,
	type LiveToolDeclaration,
	LiveVoiceSession,
} from './live-voice-session'

export interface PendingLiveStart {
	gen: number
	audio: ArrayBuffer[]
	pendingText: string[]
	interrupted: boolean
}

const DUAL_DELEGATE_TOOL_DECLARATIONS: readonly LiveToolDeclaration[] = [
	{
		name: DELEGATE_TOOL_NAME,
		description:
			'Delegate complex reasoning, multi-step tasks, or MCP/tool execution to Think on the voice channel and get back a concise spoken answer.',
		parameters: {
			type: 'object',
			properties: {
				task: {
					type: 'string',
					description: 'The question or task for Think to handle.',
				},
			},
			required: ['task'],
		},
	},
]

function sendVoiceError(connection: Connection, message: string) {
	connection.send(
		JSON.stringify({
			type: 'error',
			message,
			retryable: false,
		}),
	)
}

async function buildLiveTools(
	mode: 'live' | 'dual',
	getTools: () => ToolSet,
): Promise<readonly LiveToolDeclaration[]> {
	if (mode === 'dual') {
		return DUAL_DELEGATE_TOOL_DECLARATIONS
	}
	const toolSet = getTools()
	const eligibleTools = Object.entries(toolSet).filter(
		(entry): entry is [string, NonNullable<(typeof toolSet)[string]>] =>
			Boolean(entry[1]?.execute && !entry[1].needsApproval),
	)
	return Promise.all(
		eligibleTools.map(async ([name, t]): Promise<LiveToolDeclaration> => {
			const schema = (await asSchema(t.inputSchema).jsonSchema) as Record<string, unknown>
			return {
				name,
				description: typeof t.description === 'string' ? t.description : name,
				parameters: schema,
			}
		}),
	)
}

export interface StartLiveCallDeps {
	isSubAgent: () => boolean
	gate: (loaded: Loaded, origin: TurnOrigin) => Promise<SpendGateDecision>
	byokLeg: (orgId: string, modelId: string) => Promise<ByokLeg>
	liveSocketConnect: () => LiveSocketConnect | undefined
	getTools: () => ToolSet
	addMessages: (messages: UIMessage[]) => Promise<void>
	runVoiceTurn: (
		input: string,
		callback: Parameters<Parameters<typeof streamTurnText>[0]>[0],
		signal?: AbortSignal,
	) => Promise<void>
	isCurrentGen: (connectionId: string, gen: number) => boolean
	registerCall: (connectionId: string, call: CallMeter) => void
	touchActiveCall: (connectionId: string) => void
	registerLiveSession: (connectionId: string, session: LiveVoiceSession) => void
	takePendingLiveStart: (connectionId: string, gen: number) => PendingLiveStart | undefined
	endLiveCall: (connectionId: string) => Promise<void>
}

/** Validates voice/billing/BYOK preconditions and starts a full-duplex Live Agent voice session. */
export async function startLiveVoiceCall(
	deps: StartLiveCallDeps,
	connection: Connection,
	loaded: Loaded,
	gen: number,
): Promise<void> {
	if (deps.isSubAgent()) {
		sendVoiceError(connection, 'Voice is disabled for sub-agents')
		return
	}
	if (!loaded.def.voice.enabled || !loaded.row.voiceEnabled) {
		sendVoiceError(
			connection,
			!loaded.def.voice.enabled
				? 'Voice is disabled for this agent'
				: 'Voice is disabled for this organization',
		)
		return
	}
	if ((await deps.gate(loaded, 'user')).action === 'refuse') {
		sendVoiceError(connection, 'Call refused by billing limit')
		return
	}
	const { mode, live, turnInstructions } = loaded.def.voice
	if (mode === 'pipeline') return
	let leg: ByokLeg
	try {
		leg = await deps.byokLeg(loaded.row.organizationId, live.model)
	} catch (error) {
		sendVoiceError(connection, error instanceof Error ? error.message : 'Live voice key error')
		return
	}
	if (leg.kind !== 'byok') {
		sendVoiceError(connection, `Live voice model ${live.model} requires a BYOK provider key.`)
		return
	}
	const api = byokLiveApi({ modelId: live.model, baseUrl: leg.baseUrl })
	if (!api) {
		sendVoiceError(connection, `Live voice model ${live.model} is not supported.`)
		return
	}
	const tools = await buildLiveTools(mode, deps.getTools)
	if (!deps.isCurrentGen(connection.id, gen)) return
	const baseInstructions = [loaded.def.instructions, turnInstructions].filter(Boolean).join('\n\n')
	const instructions =
		mode === 'dual'
			? [baseInstructions, live.dual.delegationInstructions].filter(Boolean).join('\n\n')
			: baseInstructions
	const call: CallMeter = {
		startedAt: Date.now(),
		lastActivity: Date.now(),
		sttModel: live.model,
		ttsChars: new Map(),
		connection,
		idleTimer: undefined,
	}
	deps.registerCall(connection.id, call)

	let transcriptQueue: Promise<void> = Promise.resolve()
	const session = new LiveVoiceSession({
		api,
		model: vendorModelId(live.model),
		speaker: live.speaker,
		instructions,
		leg,
		connection,
		tools,
		vad: live.vad,
		transcription: live.transcription,
		connect: deps.liveSocketConnect(),
		onActivity: () => {
			deps.touchActiveCall(connection.id)
		},
		onTranscriptCommit: (role, text) => {
			// Think's session is the only history: persist spoken live turns into the thread in order.
			transcriptQueue = transcriptQueue
				.then(() =>
					deps.addMessages([
						{
							id: crypto.randomUUID(),
							role,
							parts: [{ type: 'text', text }],
						},
					]),
				)
				.catch((error: unknown) =>
					console.error('Saving live voice transcript to Think session failed', error),
				)
		},
		onToolCall: async (name, args, signal) => {
			deps.touchActiveCall(connection.id)
			if (mode === 'dual' && name === DELEGATE_TOOL_NAME) {
				const task = typeof args.task === 'string' ? args.task : JSON.stringify(args)
				const thinkSignal = AbortSignal.any([signal, AbortSignal.timeout(live.dual.thinkTimeoutMs)])
				let text = ''
				for await (const delta of streamTurnText((callback) =>
					deps.runVoiceTurn(task, callback, thinkSignal),
				)) {
					text += delta
				}
				const spoken = (loaded.def.voice.plainSpeech ? speakable(text) : text) ?? text
				return { answer: spoken || 'Done.' }
			}
			const found = deps.getTools()[name]
			if (!found?.execute) return { error: `Unknown tool: ${name}` }
			const result: unknown = await found.execute(args as never, {
				toolCallId: `live-${Date.now()}`,
				messages: [],
				abortSignal: signal,
				context: undefined as never,
			})
			return result
		},
		onFatalError: () => {
			void deps.endLiveCall(connection.id)
		},
	})
	// A setup that fails at once (no key, bad base URL) ends the session, and its call, inside the constructor:
	// registering it now would leave a dead session answering this connection's messages until it closes.
	if (session.ended) return
	deps.registerLiveSession(connection.id, session)
	const pending = deps.takePendingLiveStart(connection.id, gen)
	if (pending) {
		for (const chunk of pending.audio) session.sendAudio(chunk)
		for (const text of pending.pendingText) session.sendText(text)
		if (pending.interrupted) session.interrupt()
	}
}
