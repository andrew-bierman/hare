#!/usr/bin/env bun
/**
 * One real GPT-Live session, driven with the frames Hare's adapter sends, to check them against OpenAI.
 * The adapter was written from the public docs and tested against a fake server only.
 *
 * It starts a session, streams silence as the microphone, asks the model (as typed text) to greet and
 * then to look something up, answers the delegation that should follow, and closes. It costs a few cents.
 *
 * Usage:
 *   OPENAI_API_KEY=sk-... bun scripts/gpt-live-smoke.ts [--model gpt-live-1.2] [--out reply.pcm]
 *
 * `--out` saves what the model said as raw mono PCM16 at 24 kHz
 * (`ffplay -f s16le -ar 24000 -ch_layout mono reply.pcm`).
 */
import { writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import {
	gptLiveAppendFrame,
	gptLiveAudioAppendFrame,
	gptLiveCloseFrame,
	gptLiveStartFrame,
	gptLiveUrl,
	parseGptLiveServerFrame,
} from '../apps/agents/src/gptlive-protocol'
import { VENDOR_VOICE_MODELS } from '../packages/kit/src/catalog'

const RUN_MS = 25_000
const CLOSE_WAIT_MS = 15_000
const SILENCE_100_MS = new ArrayBuffer(3_200)

const { values } = parseArgs({ options: { model: { type: 'string' }, out: { type: 'string' } } })
const catalogued = VENDOR_VOICE_MODELS.live.find((m) => m.id.startsWith('openai/gpt-live'))
const model = values.model ?? catalogued?.id.slice('openai/'.length)
const apiKey = process.env.OPENAI_API_KEY
if (!apiKey || !model) {
	console.error('Set OPENAI_API_KEY, and pass --model if the catalog has no GPT-Live model.')
	process.exit(2)
}

const seen = {
	started: false,
	audioBytes: 0,
	said: '',
	acknowledged: 0,
	delegations: 0,
	finalSeconds: null as number | null,
	closeReason: '',
	errors: [] as string[],
	unparsed: new Map<string, number>(),
}
const audio: Uint8Array[] = []
let mic: ReturnType<typeof setInterval> | undefined

// Bun's WebSocket takes request headers; the browser one does not.
const socket = new WebSocket(gptLiveUrl({}).replace(/^https:/, 'wss:'), {
	headers: { Authorization: `Bearer ${apiKey}` },
} as unknown as string[])

const send = (frame: string) => socket.send(frame)

socket.addEventListener('open', () => {
	send(
		gptLiveStartFrame({
			model,
			voice: catalogued?.speakers[0],
			instructions:
				'Be brief. For anything about orders, delegate to the backend and say only what it returns.',
		}),
	)
})

socket.addEventListener('message', ({ data }) => {
	const text = typeof data === 'string' ? data : new TextDecoder().decode(data as ArrayBuffer)
	const events = parseGptLiveServerFrame(text)
	if (events.length === 0) {
		const type = String((JSON.parse(text) as { type?: unknown }).type)
		seen.unparsed.set(type, (seen.unparsed.get(type) ?? 0) + 1)
	}
	for (const event of events) {
		switch (event.type) {
			case 'started':
				seen.started = true
				console.log(`session.started ${event.sessionId}`)
				mic = setInterval(() => send(gptLiveAudioAppendFrame(SILENCE_100_MS)), 100)
				send(
					gptLiveAppendFrame({
						kind: 'thinking',
						content:
							'The caller typed "Hello. Where is my order 1234?". Greet them, then find out. Reply aloud now.',
						delegationId: null,
						eventId: 'smoke_typed',
					}),
				)
				setTimeout(() => {
					clearInterval(mic)
					send(gptLiveCloseFrame())
					setTimeout(() => finish('session.closed did not arrive'), CLOSE_WAIT_MS)
				}, RUN_MS)
				break
			case 'audio':
				seen.audioBytes += event.data.byteLength
				audio.push(new Uint8Array(event.data))
				break
			case 'output-transcript':
				seen.said += event.text
				break
			case 'input-transcript':
				console.log(`heard: ${event.text}`)
				break
			case 'delegation':
				seen.delegations += 1
				console.log(`session.delegation.created ${event.id} at ${event.offsetMs} ms`)
				send(
					gptLiveAppendFrame({
						kind: 'commentary',
						content: 'Order 1234 shipped today and arrives on Thursday.',
						delegationId: event.id,
						eventId: `smoke_result_${seen.delegations}`,
					}),
				)
				break
			case 'appended':
				seen.acknowledged += 1
				console.log(`acknowledged ${event.clientEventId}`)
				break
			case 'usage':
				break
			case 'closed':
				seen.finalSeconds = event.seconds
				seen.closeReason = event.reason
				finish()
				break
			case 'error':
				seen.errors.push(`${event.code ?? 'no code'}: ${event.message}`)
				console.error(`error ${event.code ?? ''} ${event.message}`)
				if (!seen.started) finish('session.start was refused')
				break
		}
	}
})

socket.addEventListener('close', ({ code }) =>
	finish(`socket closed (code ${code}) before session.closed`),
)
socket.addEventListener('error', () =>
	finish('socket error: check the key and that it has GPT-Live access'),
)

let finished = false
function finish(problem?: string) {
	if (finished) return
	finished = true
	clearInterval(mic)
	if (values.out && audio.length > 0) writeFileSync(values.out, Buffer.concat(audio))
	const checks: [string, boolean, string][] = [
		['session.start accepted', seen.started, ''],
		['model audio received', seen.audioBytes > 0, `${seen.audioBytes} bytes`],
		['model speech transcribed', seen.said.trim().length > 0, JSON.stringify(seen.said.trim())],
		['typed text acknowledged', seen.acknowledged > 0, `${seen.acknowledged} acknowledgments`],
		['delegation raised and answered', seen.delegations > 0, `${seen.delegations} delegations`],
		['result spoken', /thursday/i.test(seen.said), ''],
		['no commands refused', seen.errors.length === 0, seen.errors.join('; ')],
		[
			'session.closed with final usage',
			seen.closeReason === 'close_requested' && seen.finalSeconds !== null,
			`${seen.closeReason} ${seen.finalSeconds ?? '?'} s`,
		],
	]
	for (const [name, ok, detail] of checks)
		console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`)
	if (seen.unparsed.size > 0) {
		console.log('Server events the adapter ignores:', Object.fromEntries(seen.unparsed))
	}
	if (problem) console.error(problem)
	try {
		socket.close()
	} catch {
		// Already closed.
	}
	process.exit(checks.every(([, ok]) => ok) && !problem ? 0 : 1)
}
