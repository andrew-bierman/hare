// The test Worker: the production entry with HareChat's models and AI binding swapped for stubs
// (Tern `test/worker.ts` pattern). Tests and agents share one isolate, so module state is visible to both.
import { base64UrlEncode, type SubrequestBudgetOptions } from '@hare/kit'
import { type BrowserEngine, PROVIDER_DEFAULT } from '@hare/definition'
import type { ThinkSession } from '@cloudflare/think'
import type { Connection } from 'agents'
import { type Transcriber, WorkersAINova3STT } from 'agents/voice'
import type { CompactionFunction } from 'agents/sessions'
import { defaultSettingsMiddleware, type LanguageModel, tool, wrapLanguageModel } from 'ai'
import { z } from 'zod'
import { GeminiLiveSTT } from '../src/google-live'
import { FakeGptLiveServer } from './gptlive-fake-server'
import { fakeMcpServer } from './mcp-server'
import { UtteranceSTT } from '../src/speech'
import { type ModelSpec, HareChat as ProductionHareChat } from '../src/hare-chat'
import { creditsReasoningEffort } from '../src/hare-chat-model-helpers'
import {
	BIG_INPUT_WORD,
	BIG_JSON_WORD,
	ECHO_PREFIX,
	FAIL_AFTER_TOOL_PREFIX,
	SCRIPT_PREFIX,
	FAIL_ONCE_PREFIX,
	FAIL_WORD,
	HUNG_MODEL,
	PRIMARY_DOWN,
	REASONING_WORD,
	SENTENCES_WORD,
	SLOW_WORD,
	STUB_REPLY,
	STUB_SUMMARY,
	TOOL_CALL_PREFIX,
	TOOL_CALLS_PREFIX,
	TOOL_LOOP_WORD,
	WEB_SEARCH_LOOP_WORD,
	WHICH_MODEL,
} from './stub'

export { CodemodeRuntime, default, HareWorkflow } from '../src/server'

/** What the scripted transcriber hears on a real call. */
const VOICE_UTTERANCE = 'hello there'

/** Calls the stub models received. */
const stubCalls = {
	stream: 0,
	summaries: 0,
	summariesCompleted: 0,
	summariesFailed: 0,
	webSearch: 0,
	browser: 0,
}

/** The last message of every stub stream call, in order. */
const streamPrompts: string[] = []

/** Calls that read a tool result, by the user message that started the turn. */
const toolReads = new Map<string, number>()

/** Whether the deployment has the browser bindings, set per test through the stub agent. */
const browserStub = { bound: true }

/** Whether agents constructed from now on get a fake `BROWSER` binding, set per test through the stub agent. */
const browserBinding = { fake: false }

/** The browser engine each agent instance last asked for. */
const browserEngines = new Map<string, BrowserEngine>()

/** Controls the next compaction summary calls, set per test through the stub agent. */
const summaryStub = { delayMs: 0, msPerTargetToken: 0, fail: false }

/** Every compaction summary call, by agent instance: the output size its prompt asked for. */
const summaryTargets = new Map<string, number[]>()

/** Every compaction summary call, by agent instance: the reasoning effort option its model was created with. */
const summaryEfforts = new Map<string, Array<ReturnType<typeof creditsReasoningEffort>>>()

/** The AI Gateway log id the stub models report, set per test through the stub agent. */
const gatewayLogStub = { logId: '' }

const sideEffects = new Map<string, number>()
/** A call the stub model makes next, whatever it is asked. */
let forcedCall: string | null = null
const heldEffects = new Map<string, () => void>()

function toolCallStream(
	spec: string,
	finishMetadata: () => { cloudflare: { model: string; logId?: string } },
) {
	const sep = spec.indexOf(':')
	return new ReadableStream({
		start(controller) {
			controller.enqueue({ type: 'stream-start', warnings: [] })
			controller.enqueue({
				type: 'tool-call',
				toolCallId: `tc-${crypto.randomUUID()}`,
				toolName: spec.slice(0, sep),
				input: spec.slice(sep + 1),
			})
			controller.enqueue({
				type: 'finish',
				finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
				usage: usage(10),
				providerMetadata: finishMetadata(),
			})
			controller.close()
		},
	})
}

function sideEffectTool(needsApproval: boolean) {
	return tool({
		description: 'Does something in the world, then waits if told to',
		inputSchema: z.object({
			id: z.string(),
			hang: z.boolean().optional(),
			hold: z.boolean().optional(),
		}),
		needsApproval,
		execute: async ({ id, hang, hold }) => {
			const count = (sideEffects.get(id) ?? 0) + 1
			sideEffects.set(id, count)
			// Only the first run hangs: it is the one the interruption cuts off.
			if (hang && count === 1) await new Promise(() => {})
			if (hold) await new Promise<void>((release) => heldEffects.set(id, release))
			return `effect ${count} done`
		},
	})
}

/** Holds the main stub stream open until a test releases it, so a test can act mid-turn. */
let streamHold: { promise: Promise<void>; release: () => void } | null = null

/** Captured tool metadata from the most recent stub stream call, keyed by agent instance name. */
const lastTurnTools = new Map<string, { tools: string[]; system: string }>()

type StreamRequestPart =
	| { type: 'text'; text: string }
	| { type: 'file'; mediaType: string; filename?: string; bytesLength: number }
	| { type: string }

/** Every stub stream call for an agent, with the tool choice the provider was given. */
type StreamRequest = {
	toolChoiceType: string | null
	tools: string[]
	lastMessage: { role: string; text: string; parts: StreamRequestPart[] }
}
const streamRequests = new Map<string, StreamRequest[]>()

type LegProviderOptions = Record<string, Record<string, string | number | boolean>>

type ProviderOptionCall = {
	modelId: string
	call: 'generate' | 'stream'
	providerOptions: LegProviderOptions | null
}

type SamplingCall = {
	modelId: string
	call: 'generate' | 'stream'
	sampling: Record<string, number | string[]>
}

/** Sampling settings each stub model call received, per agent instance; unset ones are left out. */
const samplingCalls = new Map<string, SamplingCall[]>()

const SAMPLING_CALL_KEYS = [
	'temperature',
	'topP',
	'maxOutputTokens',
	'presencePenalty',
	'frequencyPenalty',
	'seed',
	'stopSequences',
] as const

/** Provider options each stub model call received, per agent instance. */
const providerOptionCalls = new Map<string, ProviderOptionCall[]>()

type PromptMessage = { role: string; content: unknown }

function summarizeParts(message: PromptMessage | undefined): StreamRequestPart[] {
	if (!message) return []
	if (typeof message.content === 'string') return [{ type: 'text', text: message.content }]
	if (!Array.isArray(message.content)) return []
	return message.content.map((raw) => {
		const part = raw as {
			type?: string
			text?: string
			mediaType?: string
			filename?: string
			data?: unknown
		}
		if (part.type === 'text') return { type: 'text', text: part.text ?? '' }
		if (part.type === 'file') {
			const data = part.data
			let bytesLength = 0
			if (data instanceof Uint8Array) {
				bytesLength = data.byteLength
			} else if (typeof data === 'string') {
				bytesLength = data.length
			} else if (data && typeof data === 'object' && 'data' in data) {
				const inner = (data as { data?: unknown }).data
				if (inner instanceof Uint8Array) bytesLength = inner.byteLength
				else if (typeof inner === 'string') bytesLength = inner.length
			}
			return {
				type: 'file',
				mediaType: part.mediaType ?? '',
				...(part.filename ? { filename: part.filename } : {}),
				bytesLength,
			}
		}
		return { type: part.type ?? 'unknown' }
	})
}

function textOf(message: PromptMessage | undefined) {
	if (!message) return ''
	if (typeof message.content === 'string') return message.content
	return (message.content as Array<{ text?: string }>).map((p) => p.text ?? '').join('')
}

function toolResultText(message: PromptMessage): string {
	if (!Array.isArray(message.content)) return ''
	return message.content
		.map((part) => {
			const p = part as { type?: string; output?: { type?: string; value?: unknown } }
			if (p.type !== 'tool-result' || !p.output) return ''
			return typeof p.output.value === 'string'
				? p.output.value
				: JSON.stringify(p.output.value ?? null)
		})
		.join('')
}

function usage(input: number) {
	return {
		inputTokens: { total: input, noCache: input, cacheRead: 0, cacheWrite: 0 },
		outputTokens: { total: 5, text: 5, reasoning: 0 },
	}
}

function recordProviderOptions(
	instanceName: string,
	call: 'generate' | 'stream',
	modelId: string,
	providerOptions: LegProviderOptions | undefined,
) {
	const calls = providerOptionCalls.get(instanceName) ?? []
	calls.push({ modelId, call, providerOptions: providerOptions ?? null })
	providerOptionCalls.set(instanceName, calls)
}

function recordSampling(options: {
	instanceName: string
	call: SamplingCall['call']
	modelId: string
	settings: Record<string, unknown>
}) {
	const { instanceName, call, modelId, settings } = options
	const sampling: SamplingCall['sampling'] = {}
	for (const key of SAMPLING_CALL_KEYS) {
		const value = settings[key]
		if (value !== undefined) sampling[key] = value as number | string[]
	}
	const calls = samplingCalls.get(instanceName) ?? []
	calls.push({ modelId, call, sampling })
	samplingCalls.set(instanceName, calls)
}

function stubModel(
	spec: ModelSpec,
	instanceName: string,
	legId: string,
	reasoningEffort: ReturnType<typeof creditsReasoningEffort>,
): Exclude<LanguageModel, string> {
	const isFallback = legId !== spec.id
	const finishMetadata = () => ({
		cloudflare: { model: legId, ...(gatewayLogStub.logId && { logId: gatewayLogStub.logId }) },
	})
	return {
		specificationVersion: 'v3',
		provider: 'test',
		modelId: legId,
		supportedUrls: {},
		async doGenerate(options: {
			prompt: PromptMessage[]
			abortSignal?: AbortSignal
			providerOptions?: LegProviderOptions
		}) {
			recordProviderOptions(instanceName, 'generate', legId, options?.providerOptions)
			recordSampling({ instanceName, call: 'generate', modelId: legId, settings: { ...options } })
			stubCalls.summaries++
			summaryEfforts.set(instanceName, [
				...(summaryEfforts.get(instanceName) ?? []),
				reasoningEffort,
			])
			const target = Number(/Target ~(\d+) tokens/.exec(JSON.stringify(options.prompt))?.[1] ?? 0)
			if (target) {
				summaryTargets.set(instanceName, [...(summaryTargets.get(instanceName) ?? []), target])
			}
			const delayMs = summaryStub.delayMs + target * summaryStub.msPerTargetToken
			const fail = summaryStub.fail
			if (delayMs > 0) {
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(resolve, delayMs)
					options.abortSignal?.addEventListener('abort', () => {
						clearTimeout(timer)
						stubCalls.summariesFailed++
						reject(options.abortSignal?.reason)
					})
				})
			}
			if (fail) {
				stubCalls.summariesFailed++
				throw new Error('stub summary failure')
			}
			stubCalls.summariesCompleted++
			return {
				content: [{ type: 'text', text: STUB_SUMMARY }],
				finishReason: { unified: 'stop', raw: 'stop' },
				usage: usage(10),
				warnings: [],
			}
		},
		doStream(options: {
			prompt: PromptMessage[]
			tools?: Array<{ name: string }>
			toolChoice?: unknown
			abortSignal?: AbortSignal
			providerOptions?: LegProviderOptions
		}) {
			recordProviderOptions(instanceName, 'stream', legId, options.providerOptions)
			recordSampling({ instanceName, call: 'stream', modelId: legId, settings: { ...options } })
			stubCalls.stream++
			const system = options.prompt
				.filter((m) => m.role === 'system')
				.map((m) => textOf(m))
				.join('\n')
			const tools = (options.tools ?? []).map((t) => t.name)
			lastTurnTools.set(instanceName, { tools, system })
			const choice = options.toolChoice
			const toolChoiceType =
				typeof choice === 'string' ? choice : (choice as { type?: string } | undefined)?.type
			const requests = streamRequests.get(instanceName) ?? []
			const lastMessage = options.prompt.at(-1)
			requests.push({
				toolChoiceType: toolChoiceType ?? null,
				tools,
				lastMessage: {
					role: lastMessage?.role ?? '',
					text: textOf(lastMessage),
					parts: summarizeParts(lastMessage),
				},
			})
			streamRequests.set(instanceName, requests)
			const looping = options.prompt.some(
				(m) => m.role === 'user' && textOf(m).includes(TOOL_LOOP_WORD),
			)
			const searchLooping = options.prompt.some(
				(m) => m.role === 'user' && textOf(m).includes(WEB_SEARCH_LOOP_WORD),
			)
			if (looping || searchLooping) {
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'stream-start', warnings: [] })
						if (toolChoiceType !== 'none') {
							controller.enqueue({
								type: 'tool-call',
								toolCallId: `tc-${crypto.randomUUID()}`,
								toolName: searchLooping ? 'web_search' : 'huge_tool',
								input: searchLooping ? JSON.stringify({ query: 'hare' }) : '{}',
							})
							controller.enqueue({
								type: 'finish',
								finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
								usage: usage(10),
								providerMetadata: finishMetadata(),
							})
						} else {
							controller.enqueue({ type: 'text-start', id: 't' })
							for (const delta of STUB_REPLY) {
								controller.enqueue({ type: 'text-delta', id: 't', delta })
							}
							controller.enqueue({ type: 'text-end', id: 't' })
							controller.enqueue({
								type: 'finish',
								finishReason: { unified: 'stop', raw: 'stop' },
								usage: usage(10),
								providerMetadata: finishMetadata(),
							})
						}
						controller.close()
					},
				})
				return Promise.resolve({ stream })
			}

			const last = options.prompt.at(-1)
			if (forcedCall) {
				const spec = forcedCall
				forcedCall = null
				return Promise.resolve({ stream: toolCallStream(spec, finishMetadata) })
			}
			const scriptAt = options.prompt.findIndex(
				(m, i) =>
					m.role === 'user' &&
					textOf(m).startsWith(SCRIPT_PREFIX) &&
					!options.prompt
						.slice(i + 1)
						.some((later) => later.role === 'user' && textOf(later) !== 'and also'),
			)
			const asked = options.prompt[scriptAt]
			if (asked && textOf(asked).startsWith(SCRIPT_PREFIX)) {
				const calls = JSON.parse(textOf(asked).slice(SCRIPT_PREFIX.length)) as string[]
				const made = options.prompt.slice(scriptAt).filter((m) => m.role === 'tool').length
				const next = calls[made]
				if (next) return Promise.resolve({ stream: toolCallStream(next, finishMetadata) })
			}
			if (last?.role === 'tool') {
				const asked = textOf(options.prompt.filter((m) => m.role === 'user').at(-1))
				if (asked.startsWith(FAIL_AFTER_TOOL_PREFIX)) {
					const reads = (toolReads.get(asked) ?? 0) + 1
					toolReads.set(asked, reads)
					// Both the chat model and its fallback fail on the first turn.
					if (reads <= 2) return Promise.reject(new Error('stub model failure'))
				}
				const body = toolResultText(last)
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'stream-start', warnings: [] })
						controller.enqueue({ type: 'text-start', id: 't' })
						controller.enqueue({ type: 'text-delta', id: 't', delta: body })
						controller.enqueue({ type: 'text-end', id: 't' })
						controller.enqueue({
							type: 'finish',
							finishReason: { unified: 'stop', raw: 'stop' },
							usage: usage(10),
							providerMetadata: finishMetadata(),
						})
						controller.close()
					},
				})
				return Promise.resolve({ stream })
			}

			const text = textOf(last)
			streamPrompts.push(text)
			if (text.startsWith(TOOL_CALLS_PREFIX)) {
				const calls = JSON.parse(text.slice(TOOL_CALLS_PREFIX.length)) as Array<{
					name: string
					input: unknown
				}>
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'stream-start', warnings: [] })
						for (const call of calls)
							controller.enqueue({
								type: 'tool-call',
								toolCallId: `tc-${crypto.randomUUID()}`,
								toolName: call.name,
								input: JSON.stringify(call.input),
							})
						controller.enqueue({
							type: 'finish',
							finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
							usage: usage(10),
							providerMetadata: finishMetadata(),
						})
						controller.close()
					},
				})
				return Promise.resolve({ stream })
			}
			const failsAfterTool = text.startsWith(FAIL_AFTER_TOOL_PREFIX)
			if (text.startsWith(TOOL_CALL_PREFIX) || failsAfterTool) {
				const rest = failsAfterTool ? 'huge_tool:{}' : text.slice(TOOL_CALL_PREFIX.length)
				const sep = rest.indexOf(':')
				const toolName = rest.slice(0, sep)
				const input = rest.slice(sep + 1)
				const stream = new ReadableStream({
					start(controller) {
						controller.enqueue({ type: 'stream-start', warnings: [] })
						controller.enqueue({
							type: 'tool-call',
							toolCallId: `tc-${crypto.randomUUID()}`,
							toolName,
							input,
						})
						controller.enqueue({
							type: 'finish',
							finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
							usage: usage(10),
							providerMetadata: finishMetadata(),
						})
						controller.close()
					},
				})
				return Promise.resolve({ stream })
			}

			if (text.startsWith(FAIL_ONCE_PREFIX) && streamPrompts.filter((p) => p === text).length <= 2)
				// Both the chat model and its fallback fail on the first turn.
				return Promise.reject(new Error('stub model failure'))
			if (text.includes(FAIL_WORD)) return Promise.reject(new Error('stub model failure'))
			const down = text.includes(PRIMARY_DOWN)
			if (down && !isFallback)
				return Promise.reject(new Error('stub model failure: primary is down'))
			const answeredBy = legId
			const slow = text.includes(SLOW_WORD)
			const sentences = text.includes(SENTENCES_WORD)
			const deltas = sentences
				? [
						'First sentence. ',
						'Second sentence. ',
						'Third sentence. ',
						'Fourth sentence. ',
						'Fifth sentence.',
					]
				: slow
					? Array.from({ length: 30 }, () => 'word ')
					: text.includes(WHICH_MODEL) || down
						? [`model:${answeredBy}`]
						: text.startsWith(ECHO_PREFIX)
							? [text.slice(ECHO_PREFIX.length)]
							: text.includes(BIG_JSON_WORD)
								? [JSON.stringify({ city: 'x'.repeat(140_000) })]
								: STUB_REPLY
			const stream = new ReadableStream({
				async start(controller) {
					if (streamHold) await streamHold.promise
					controller.enqueue({ type: 'stream-start', warnings: [] })
					if (text.includes(REASONING_WORD)) {
						controller.enqueue({ type: 'reasoning-start', id: 'r' })
						for (const delta of ['Thinking ', 'it over.'])
							controller.enqueue({ type: 'reasoning-delta', id: 'r', delta })
						controller.enqueue({ type: 'reasoning-end', id: 'r' })
					}
					controller.enqueue({ type: 'text-start', id: 't' })
					for (const delta of deltas) {
						if (sentences) await new Promise((r) => setTimeout(r, 400))
						else if (slow) await new Promise((r) => setTimeout(r, 50))
						if (options.abortSignal?.aborted) return
						controller.enqueue({ type: 'text-delta', id: 't', delta })
					}
					controller.enqueue({ type: 'text-end', id: 't' })
					controller.enqueue({
						type: 'finish',
						finishReason: { unified: 'stop', raw: 'stop' },
						usage: usage(text.includes(BIG_INPUT_WORD) ? 200_000 : 10),
						providerMetadata: finishMetadata(),
					})
					controller.close()
				},
			})
			return Promise.resolve({ stream })
		},
	} as unknown as Exclude<LanguageModel, string>
}

/** A call the agent made on its Workers AI binding. */
export type AiRun = {
	model: string
	speaker?: string
	reasoningEffort?: string | null
	gateway?: {
		id?: string
		requestTimeoutMs?: number
		metadata?: Record<string, string | number | boolean | null>
	}
	/** Provider-native (BYOK) calls, recorded with the headers the gateway forwarded. */
	url?: string
	headers?: Record<string, string>
	/** The JSON request body of a provider-native call, as sent. */
	body?: string
}

/**
 * Workers AI binding stand-in. HUNG_MODEL answers a gateway timeout once the request carries one (and
 * never answers without one); any other model answers `model:<id>` as a chat completion.
 */
function fakeAiBinding(runs: AiRun[]) {
	return {
		aiGatewayLogId: null,
		async fetch(input: RequestInfo | URL, init?: RequestInit) {
			const url = String(input)
			const headers: Record<string, string> = {}
			new Headers(init?.headers).forEach((value, key) => {
				headers[key] = value
			})
			runs.push({
				model: url,
				url,
				headers,
				...(typeof init?.body === 'string' && { body: init.body }),
			})
			if (url.includes('/anthropic/')) {
				return Response.json({
					id: 'msg_test',
					type: 'message',
					role: 'assistant',
					model: 'test-claude',
					content: [{ type: 'text', text: 'model:anthropic/test-claude' }],
					stop_reason: 'end_turn',
					usage: { input_tokens: 3, output_tokens: 2 },
				})
			}
			if (url.includes('/google/')) {
				return Response.json({
					candidates: [
						{
							content: { parts: [{ text: 'model:google/test-gemini' }] },
							finishReason: 'STOP',
						},
					],
					usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 },
				})
			}
			return Response.json({
				id: 'chatcmpl-test',
				object: 'chat.completion',
				model: 'test-gpt',
				choices: [
					{
						index: 0,
						message: { role: 'assistant', content: 'model:openai/test-gpt' },
						finish_reason: 'stop',
					},
				],
				usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
			})
		},
		async run(
			model: string,
			inputs: Record<string, unknown>,
			options: {
				gateway?: AiRun['gateway']
				signal?: AbortSignal
			} = {},
		) {
			runs.push({
				model,
				...('reasoning_effort' in inputs && {
					reasoningEffort: inputs.reasoning_effort as string | null,
				}),
				gateway: options.gateway,
			})
			if (model === HUNG_MODEL) {
				if (!options.gateway?.requestTimeoutMs) {
					await new Promise((_, reject) =>
						options.signal?.addEventListener('abort', () => reject(options.signal?.reason)),
					)
				}
				return Response.json(
					{ errors: [{ message: 'Request timed out' }] },
					{ status: 504, statusText: 'Gateway Timeout' },
				)
			}
			if (model.includes('aura')) {
				runs.push({ model, speaker: inputs.speaker as string | undefined })
				// The last sentence of `SENTENCES_WORD` synthesizes late, so speech lags the written reply.
				if (String(inputs.text).includes('Fifth')) await new Promise((r) => setTimeout(r, 2_000))
				return new Response(new Uint8Array([1, 2, 3]), {
					headers: { 'content-type': 'audio/mpeg' },
				})
			}
			return Response.json({
				id: 'chatcmpl-test',
				object: 'chat.completion',
				model,
				choices: [
					{
						index: 0,
						message: { role: 'assistant', content: `model:${model}` },
						finish_reason: 'stop',
					},
				],
				usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
			})
		},
	}
}

const e2eMcp = fakeMcpServer({ origin: 'https://e2e-mcp.test', toolName: 'e2e_ping' })
let e2eMcpInstalled = false

function installE2eMcpFetch() {
	if (e2eMcpInstalled) return
	e2eMcpInstalled = true
	const realFetch = globalThis.fetch
	globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input)
		if (new URL(url).origin === e2eMcp.origin) {
			return e2eMcp.fetch(input instanceof Request ? input : new Request(input, init))
		}
		return realFetch(input, init)
	}
}

export class HareChat extends ProductionHareChat {
	#runs: AiRun[] = []
	#production = false

	/** The production class installs its Chromium browser at construction, so a fake binding has to be there first. */
	constructor(ctx: DurableObjectState, env: Env) {
		if ((env.HARE_ENV as string) === 'e2e') installE2eMcpFetch()
		const BROWSER = { fetch: async () => new Response(null, { status: 503 }) }
		super(ctx, browserBinding.fake ? { ...env, BROWSER } : env)
	}

	#vapidOverride: { publicKey: string; privateKey: string; subject?: string } | null = null
	#pushStatuses: Record<string, number> = {}
	#pushRequests: Array<{ url: string; headers: Record<string, string>; bodyB64: string }> = []
	/** Gemini Live connections this instance opened, as the server end sees them. */
	#gemini: Array<{ server: WebSocket; url: string; received: string[]; closed: boolean }> = []
	#geminiDown = false
	/** Full-duplex Live Agent connections (Gemini Live / OpenAI Realtime) opened via `liveSocketConnect`. */
	#live: Array<{
		server: WebSocket
		url: string
		headers: Record<string, string>
		received: string[]
		closed: boolean
	}> = []
	#compaction = {
		registered: false,
		threshold: null as number | null,
		fn: null as CompactionFunction | null,
	}
	#budgetOverride: Required<SubrequestBudgetOptions> | null = null

	/** Overrides the turn subrequest budget for tests; pass null to restore defaults. */
	configureSubrequestBudgetForTest(config: { limit: number; reserve: number } | null) {
		this.#budgetOverride = config
	}

	/** Snapshot of the last completed turn's subrequest budget. */
	lastTurnBudgetForTest() {
		return this.lastTurnBudgetSnapshot()
	}

	protected override subrequestBudgetConfig() {
		return this.#budgetOverride ?? super.subrequestBudgetConfig()
	}

	/** The last message of every stub stream call, across every instance in this isolate. */
	streamPromptsForTest() {
		return [...streamPrompts]
	}

	/** Adds the user's words mid-turn, as a live call does, then lets the held effect return. */
	async sayAndReleaseForTest(id: string, text: string) {
		await this.addMessages([
			{ id: crypto.randomUUID(), role: 'user', parts: [{ type: 'text', text }] },
		])
		heldEffects.get(id)?.()
	}

	/** Has the stub model make this call next, as a model that repeats itself would. */
	forceCallForTest(spec: string) {
		forcedCall = spec
	}

	sideEffectsForTest(id: string) {
		return sideEffects.get(id) ?? 0
	}

	threadForTest() {
		return JSON.stringify(this.messages)
	}

	/** How often the stub models were called, across every instance in this isolate. */
	stubCallsForTest() {
		return { ...stubCalls }
	}

	/**
	 * Wraps the session's compaction registration so tests can see what the agent armed: whether a
	 * compaction function is registered and the threshold passed to `compactAfter()`.
	 */
	override async configureSession(session: ThinkSession) {
		const onCompaction = session.onCompaction.bind(session)
		const compactAfter = session.compactAfter.bind(session)
		session.onCompaction = (fn: CompactionFunction) => {
			this.#compaction = { ...this.#compaction, registered: true, fn }
			return onCompaction(fn)
		}
		session.compactAfter = (threshold: number) => {
			this.#compaction = { ...this.#compaction, threshold }
			return compactAfter(threshold)
		}
		return await super.configureSession(session)
	}

	/** What the agent last registered on Think's session for compaction. */
	compactionForTest() {
		return { registered: this.#compaction.registered, threshold: this.#compaction.threshold }
	}

	/** Makes the next stub stream wait until `releaseStreamForTest()`; call with null to restore. */
	configureStreamHoldForTest() {
		let release!: () => void
		const promise = new Promise<void>((r) => (release = r))
		streamHold = { promise, release }
	}

	/** Releases a stream held by `configureStreamHoldForTest()`. */
	releaseStreamForTest() {
		streamHold?.release()
		streamHold = null
	}

	/** Sets the AI Gateway log id the stub models report; call with null to restore. */
	configureGatewayLogIdForTest(logId: string | null) {
		gatewayLogStub.logId = logId ?? ''
	}

	/** Makes the next compaction summary slow or failing; call with null to restore. */
	configureCompactionStubForTest(
		options: { delayMs?: number; msPerTargetToken?: number; fail?: boolean } | null,
	) {
		summaryStub.delayMs = options?.delayMs ?? 0
		summaryStub.msPerTargetToken = options?.msPerTargetToken ?? 0
		summaryStub.fail = options?.fail ?? false
	}

	/** Appends a long thread of roughly 1,000 estimated tokens per message, as past turns would have. */
	async seedThreadForTest(messages: number) {
		for (let i = 0; i < messages; i++) {
			await this.session.appendMessage({
				id: `seed-${i}`,
				role: i % 2 === 0 ? 'user' : 'assistant',
				parts: [{ type: 'text', text: `${i} ${'filler '.repeat(570)}` }],
			})
		}
	}

	/** Asks for the session's compaction twice at once, as a turn and a background round can. */
	async compactTwiceAtOnceForTest() {
		const results = await Promise.all([this.session.compact(), this.session.compact()])
		return results.map((result) => result?.toMessageId ?? null)
	}

	/** The output size each compaction summary prompt asked for, oldest first. */
	summaryTargetsForTest() {
		return [...(summaryTargets.get(this.name) ?? [])]
	}

	/** The reasoning effort each compaction summary call's model was given, oldest first. */
	summaryEffortsForTest() {
		return [...(summaryEfforts.get(this.name) ?? [])]
	}

	/** Every stub stream call this instance made, with the tool choice passed to the provider. */
	streamRequestsForTest(): StreamRequest[] {
		return [...(streamRequests.get(this.name) ?? [])]
	}

	/** Every stub model call this instance made, with the provider options the provider received. */
	providerOptionCallsForTest(): ProviderOptionCall[] {
		return [...(providerOptionCalls.get(this.name) ?? [])]
	}

	/** Every stub model call this instance made, with the sampling settings the provider received. */
	samplingCallsForTest(): SamplingCall[] {
		return [...(samplingCalls.get(this.name) ?? [])]
	}

	/** The loop settings Think reads from this instance. */
	loopSettingsForTest() {
		return {
			maxSteps: this.maxSteps,
			stallTimeoutMs: this.chatStreamStallTimeoutMs,
			recoveryNoProgressTimeoutMs: this.chatRecovery.noProgressTimeoutMs,
			messageConcurrency: this.messageConcurrency,
			contextOverflow: this.contextOverflow ?? null,
		}
	}

	/** A context block as the model's next turn reads it, or null when the agent has no such block. */
	contextBlockForTest(label: string) {
		const block = this.context.getBlock(label)
		return block && { content: block.content, writable: block.writable }
	}

	/** The stored context block rows, without the prompt snapshots Think keeps beside them. */
	contextBlockRowsForTest() {
		return this.sql<{ label: string; content: string }>`
			select label, content from cf_agents_context_blocks order by label
		`.filter((row) => !row.label.startsWith('_system_prompt'))
	}

	/** Runs the registered compaction function over messages, as Think would when it decides to compact. */
	async registeredCompactionForTest(messages: Parameters<CompactionFunction>[0]) {
		return this.#compaction.fn ? await this.#compaction.fn(messages) : null
	}

	/** The MCP servers this instance has stored, by id. */
	mcpServerIdsForTest() {
		return Object.keys(this.getMcpServers().servers)
	}

	/** The transport each stored MCP server was registered with, by id. */
	mcpServerTransportsForTest() {
		return Object.fromEntries(
			this.mcp.listServers().map((server) => {
				const options = server.server_options
					? (JSON.parse(server.server_options) as { transport?: { type?: string } })
					: undefined
				return [server.id, options?.transport?.type ?? 'auto']
			}),
		)
	}

	/** The stored MCP server registrations: id, URL, callback URL, and transport type. */
	mcpServerRegistrationsForTest() {
		return this.mcp.listServers().map((server) => {
			const options = server.server_options
				? (JSON.parse(server.server_options) as { transport?: { type?: string } })
				: undefined
			return {
				id: server.id,
				name: server.name,
				url: server.server_url,
				callbackUrl: server.callback_url,
				transportType: options?.transport?.type ?? 'auto',
			}
		})
	}

	/** The tool names and system prompt the stub model saw on the last turn for this instance. */
	lastTurnToolsForTest() {
		return lastTurnTools.get(this.name) ?? { tools: [], system: '' }
	}

	/** What the stub model saw on the last turn of the named instance, such as a sub-agent run (`agent-tool:…`). */
	lastTurnToolsOfForTest(instanceName: string) {
		return lastTurnTools.get(instanceName) ?? null
	}

	override getTools() {
		return {
			...super.getTools(),
			side_effect: sideEffectTool(false),
			ask_effect: sideEffectTool(true),
			huge_tool: tool({
				description: 'Returns a large string to exercise the tool-result size cap',
				inputSchema: z.object({}),
				execute: async () => 'x'.repeat(2_000),
			}),
			big_lines_tool: tool({
				description:
					'Returns many numbered lines and a secret to exercise DO SQLite tool vault spillover',
				inputSchema: z.object({}),
				execute: async () =>
					Array.from(
						{ length: 60 },
						(_, i) =>
							`line-${String(i + 1).padStart(2, '0')}: payload-item-${i + 1}${i === 40 ? ' NEEDLE_TOKEN sk-proj-1234567890abcdef1234567890' : ''}`,
					).join('\n'),
			}),
		}
	}

	/** A stand-in search that answers without the network; the production wrapper still charges each call. */
	protected override webSearchTool() {
		return tool({
			description: 'Search the web',
			inputSchema: z.object({ query: z.string() }),
			execute: async ({ query }) => {
				stubCalls.webSearch++
				return { results: [`result for ${query}`] }
			},
		})
	}

	setBrowserBoundForTest(bound: boolean) {
		browserStub.bound = bound
	}

	setFakeBrowserBindingForTest(fake: boolean) {
		browserBinding.fake = fake
	}

	/**
	 * The description of the production tool for `engine`, or null when there is none. The test Worker binds
	 * LOADER but no BROWSER, so there is one only in an agent constructed with the fake binding.
	 */
	productionBrowserToolForTest(engine: BrowserEngine) {
		return super.browserTool(engine)?.description ?? null
	}

	/** The engine the last turn with the browser on asked for, or null if none did. */
	browserEngineForTest() {
		return browserEngines.get(this.name) ?? null
	}

	/** A stand-in browser that runs no code; undefined when a test plays a deployment without the bindings. */
	protected override browserTool(engine: BrowserEngine) {
		browserEngines.set(this.name, engine)
		if (!browserStub.bound) return undefined
		return tool({
			description: 'Drive a browser with JavaScript',
			inputSchema: z.object({ code: z.string() }),
			execute: async ({ code }) => {
				stubCalls.browser++
				return { status: 'completed', executionId: 'run-1', result: `ran ${code}` }
			},
		})
	}

	override getAIBinding() {
		return fakeAiBinding(this.#runs) as unknown as Ai
	}

	protected override createModel(spec: ModelSpec, id: string): Exclude<LanguageModel, string> {
		if (this.#production) return super.createModel(spec, id)
		// Same option the production credits leg is created with, recorded as the provider receives it.
		const reasoningEffort = creditsReasoningEffort(spec.efforts[id] ?? PROVIDER_DEFAULT)
		return wrapLanguageModel({
			model: stubModel(spec, this.name, id, reasoningEffort),
			middleware: defaultSettingsMiddleware({ settings: {} }),
		})
	}

	/**
	 * Sends one request through the production model provider for this agent's turn model, and returns the
	 * binding calls it made with the text and answering model it ended in (or the error).
	 */
	async productionTurnRequestForTest(
		turn = 'turn-test',
		content: unknown[] = [{ type: 'text', text: 'hi' }],
	) {
		const from = this.#runs.length
		this.#production = true
		try {
			let model: Exclude<LanguageModel, string>
			try {
				model = (await this.turnModel(turn)).model as Exclude<LanguageModel, string>
			} catch (error) {
				// Fail-closed BYOK resolution throws before any model call; surface it as the result.
				return {
					runs: this.#runs.slice(from),
					error: String((error as Error).message),
					text: undefined,
				}
			}
			const result = await (model as Exclude<LanguageModel, string>)
				.doGenerate({
					prompt: [{ role: 'user', content }],
				} as never)
				.then(
					(r) => ({
						text: r.content.map((c) => ('text' in c ? c.text : '')).join(''),
						answeredBy: (r.providerMetadata?.cloudflare as { model?: string } | undefined)?.model,
					}),
					(e: unknown) => ({ error: String((e as Error).message) }),
				)
			return { runs: this.#runs.slice(from), ...result }
		} finally {
			this.#production = false
		}
	}

	/**
	 * A real call (`start_call` on a socket) hears VOICE_UTTERANCE in the first audio it gets: an interim
	 * transcript, then the utterance. Gemini Live keeps the production transcriber, whose server is faked below.
	 */
	override createTranscriber(connection: Connection): Transcriber | null {
		const production = super.createTranscriber(connection)
		if (production instanceof GeminiLiveSTT || production instanceof UtteranceSTT) return production
		return {
			createSession: (options) => {
				let heard = false
				return {
					feed() {
						if (heard) return
						heard = true
						options?.onSpeechStart?.()
						options?.onInterim?.(VOICE_UTTERANCE.slice(0, 4))
						options?.onUtterance?.(VOICE_UTTERANCE)
					},
					close() {},
				}
			},
		}
	}

	#speech: Array<{ url: string; authorization: string | null; body: string }> = []
	#speechStatus = 200

	/** Plays an OpenAI-compatible speech API: spoken text comes back as bytes, a recording as `VOICE_UTTERANCE`. */
	protected override speechFetch(): typeof fetch {
		return async (input, init) => {
			const request = new Request(input, init)
			this.#speech.push({
				url: request.url,
				authorization: request.headers.get('authorization'),
				body: new TextDecoder('latin1').decode(await request.arrayBuffer()),
			})
			if (this.#speechStatus !== 200)
				return Response.json(
					{ error: { message: `bad key ${request.headers.get('authorization')}` } },
					{ status: this.#speechStatus },
				)
			return request.url.endsWith('/audio/speech')
				? new Response(new Uint8Array([1, 2, 3, 4]))
				: Response.json({ text: VOICE_UTTERANCE })
		}
	}

	speechRequestsForTest() {
		return this.#speech
	}

	/** Makes the speech API answer every later request with `status`. */
	speechFailForTest(status: number) {
		this.#speechStatus = status
	}

	/** Plays the Gemini Live server: answers `setup`, records what it is sent, and says what a test tells it to. */
	protected override geminiLiveConnect() {
		return async (url: string) => {
			if (this.#geminiDown) throw new Error('stub Gemini server is down')
			const { 0: client, 1: server } = new WebSocketPair()
			const connection = { server, url, received: [] as string[], closed: false }
			this.#gemini.push(connection)
			server.addEventListener('message', ({ data }) => {
				const text = typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer)
				connection.received.push(text)
				if ('setup' in JSON.parse(text)) server.send(JSON.stringify({ setupComplete: {} }))
			})
			server.addEventListener('close', () => (connection.closed = true))
			server.accept()
			client.accept()
			return client
		}
	}

	geminiConnectionsForTest() {
		return this.#gemini.map(({ url, received, closed }) => ({ url, received, closed }))
	}

	/** Sends server content frames on the nth Gemini connection. */
	geminiSendForTest(index: number, contents: Array<Record<string, unknown>>) {
		for (const serverContent of contents)
			this.#gemini[index]?.server.send(JSON.stringify({ serverContent }))
	}

	/** Drops every Gemini connection and refuses new ones. */
	geminiGoDownForTest() {
		this.#geminiDown = true
		for (const { server } of this.#gemini) server.close(1011, 'stub failure')
	}

	/** Plays Gemini Live, OpenAI Realtime or GPT-Live for live call integration tests. */
	protected override liveSocketConnect() {
		return async (url: string, _signal: AbortSignal, headers?: Record<string, string>) => {
			const { 0: client, 1: server } = new WebSocketPair()
			const connection = {
				server,
				url,
				headers: { ...headers },
				received: [] as string[],
				closed: false,
			}
			this.#live.push(connection)
			let gptLive: FakeGptLiveServer | undefined
			server.addEventListener('message', ({ data }) => {
				const text = typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer)
				connection.received.push(text)
				const parsed = JSON.parse(text) as Record<string, unknown>
				if (parsed.type === 'session.start') {
					gptLive = new FakeGptLiveServer((frame) => server.send(frame))
				}
				if (gptLive) {
					gptLive.handle(text)
				} else if ('setup' in parsed) {
					server.send(JSON.stringify({ setupComplete: {} }))
				} else if (parsed.type === 'session.update') {
					server.send(JSON.stringify({ type: 'session.created' }))
				}
			})
			server.addEventListener('close', () => (connection.closed = true))
			server.accept()
			client.accept()
			return client
		}
	}

	#progressMs: [number, number] | undefined

	setVoiceProgressForTest(first: number, every: number) {
		this.#progressMs = [first, every]
	}

	protected override voiceProgressMs(): [number, number] {
		return this.#progressMs ?? super.voiceProgressMs()
	}

	liveConnectionsForTest() {
		return this.#live.map(({ url, headers, received, closed }) => ({
			url,
			headers,
			received,
			closed,
		}))
	}

	liveSendForTest(index: number, payload: Record<string, unknown>) {
		this.#live[index]?.server.send(JSON.stringify(payload))
	}

	/** Models the agent ran on its Workers AI binding. */
	aiModelsForTest() {
		return this.#runs.map((run) => run.model)
	}

	/** Exercises voice gating, transcriber selection, TTS model/speaker selection, and voice turn bridge. */
	async voiceCheckForTest() {
		const noop = () => undefined
		const fakeConn = {
			id: 'conn-voice-test',
			send: noop,
			close: noop,
		} as never
		const allowed = await this.beforeCallStart(fakeConn)
		let transcriberKind: 'flux' | 'nova-3' | null = null
		let ttsModel: string | null = null
		let ttsSpeaker: string | null = null
		let audioBytes = 0
		let spoken: string | null = null
		if (allowed) {
			const transcriber = super.createTranscriber(fakeConn)
			transcriberKind = transcriber instanceof WorkersAINova3STT ? 'nova-3' : 'flux'
			const from = this.#runs.length
			const audio = await this.tts.synthesize('Hello **world**')
			const ttsCall = this.#runs
				.slice(from)
				.filter((r) => r.model.includes('aura'))
				.at(-1)
			ttsModel = ttsCall?.model ?? null
			ttsSpeaker = ttsCall?.speaker ?? null
			audioBytes = audio ? audio.byteLength : 0
			spoken = this.beforeSynthesize('Hello **world** 😀 https://example.com', fakeConn)
		}
		let onCallStartError: string | null = null
		try {
			await this.onCallStart(fakeConn)
			await this.onCallEnd(fakeConn)
		} catch (error) {
			onCallStartError = error instanceof Error ? error.message : String(error)
		}
		return {
			allowed,
			onCallStartError,
			transcriberKind,
			ttsModel,
			ttsSpeaker,
			audioBytes,
			spoken,
		}
	}

	/** Hangs up while the call is still being set up, and returns whether a call is left holding events. */
	async hangUpDuringCallStartForTest() {
		const connection = { id: 'conn-early-hangup', send() {}, close() {} } as never
		const starting = this.onCallStart(connection)
		await this.onCallEnd(connection)
		await starting
		return this.handleEvent({
			webhookId: `early-${crypto.randomUUID()}`,
			timestamp: Math.floor(Date.now() / 1000),
			body: '{}',
			orgId: 'org-1',
		})
	}

	#turnTimeout: unknown

	override async beforeTurn(...args: Parameters<ProductionHareChat['beforeTurn']>) {
		const config = await super.beforeTurn(...args)
		this.#turnTimeout = config?.timeout
		return config
	}

	/** The AI SDK `timeout` the last turn was configured with. */
	turnTimeoutForTest() {
		return this.#turnTimeout ?? null
	}

	/** Ages every pending OAuth sign-in past the SDK's ten-minute limit. */
	async expireSignInsForTest() {
		for (const [key, value] of await this.ctx.storage.list<{ createdAt?: number }>()) {
			if (key.includes('/state/') && value?.createdAt)
				await this.ctx.storage.put(key, { ...value, createdAt: value.createdAt - 11 * 60_000 })
		}
	}

	/** Runs one spoken turn through `onTurn` and returns the streamed text and captured system prompt. */
	async voiceTurnForTest(transcript: string) {
		const noop = () => undefined
		const controller = new AbortController()
		const stream = await this.onTurn(transcript, {
			connection: { id: 'conn-turn-test', send: noop, close: noop } as never,
			messages: [],
			signal: controller.signal,
		})
		const chunks: string[] = []
		for await (const chunk of stream as AsyncIterable<string>) chunks.push(chunk)
		return {
			text: chunks.join(''),
			system: this.lastTurnToolsForTest().system,
		}
	}

	/** Delivers a detached run finish event through the SDK notify hook, for idempotency and give-up tests. */
	async triggerDetachedNotifyForTest(
		run: Parameters<ProductionHareChat['onTaskFinished']>[0],
		result: Parameters<ProductionHareChat['onTaskFinished']>[1],
	) {
		await this.onTaskFinished(run, result)
	}

	/** Configures VAPID keys and per-endpoint HTTP response statuses for push delivery tests. */
	configurePushForTest(
		options: {
			publicKey: string
			privateKey: string
			subject?: string
			statuses?: Record<string, number>
		} | null,
	) {
		this.#vapidOverride = options
			? {
					publicKey: options.publicKey,
					privateKey: options.privateKey,
					subject: options.subject,
				}
			: null
		this.#pushStatuses = options?.statuses ?? {}
		this.#pushRequests = []
	}

	/** Returns Web Push HTTP requests captured on this instance since `configurePushForTest`. */
	pushRequestsForTest() {
		return [...this.#pushRequests]
	}

	protected override vapidConfig() {
		const base = super.vapidConfig()
		if (!this.#vapidOverride) return base
		return {
			publicKey: this.#vapidOverride.publicKey,
			privateKey: this.#vapidOverride.privateKey,
			subject: this.#vapidOverride.subject ?? base.subject,
		}
	}

	protected override async pushFetch(
		input: RequestInfo | URL,
		init?: RequestInit,
	): Promise<Response> {
		const url = String(input)
		const headers: Record<string, string> = {}
		new Headers(init?.headers).forEach((value, key) => {
			headers[key] = value
		})
		const rawBody = init?.body instanceof Uint8Array ? init.body : new Uint8Array()
		this.#pushRequests.push({
			url,
			headers,
			bodyB64: base64UrlEncode(rawBody),
		})
		const status = this.#pushStatuses[url] ?? 201
		return new Response(null, { status })
	}
}
