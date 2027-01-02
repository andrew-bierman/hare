// An MCP server that stops mid-call to ask the member something, end to end: a real stateless MCP
// server (`input_required`), HareChat's handlers, and the prompt a connected client answers.
import { ELICITATION_CLIENT_PARAM, type ElicitationPrompt } from '@hare/definition'
import { inputRequired, McpServer } from '@modelcontextprotocol/server'
import { createMcpHandler } from 'agents/mcp/server'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { ElicitationBroker } from '../src/elicitation'
import {
	call,
	connect,
	definition,
	type Frame,
	seedAgent,
	sendChat,
	serveFakes,
	streamedText,
} from './helpers'

const ORIGIN_URL = 'https://elicit-mcp.test'
/** What the server got back for each prompt. */
const answers: unknown[] = []

const handler = createMcpHandler(
	() => {
		const server = new McpServer({ name: 'asker', version: '1.0.0' })
		server.registerTool(
			'ask_form',
			{ description: 'Asks for a name', inputSchema: z.object({}) },
			async (_args, ctx) => {
				const answer = ctx.mcpReq.inputResponses?.who
				if (!answer) {
					return inputRequired({
						inputRequests: {
							who: inputRequired.elicit({
								message: 'Who is this for?',
								requestedSchema: {
									type: 'object',
									properties: { name: { type: 'string', title: 'Name', minLength: 2 } },
									required: ['name'],
								},
							}),
						},
					})
				}
				answers.push(answer)
				return { content: [{ type: 'text' as const, text: 'answered' }] }
			},
		)
		server.registerTool(
			'ask_url',
			{ description: 'Sends the member to a page', inputSchema: z.object({}) },
			async (_args, ctx) => {
				const answer = ctx.mcpReq.inputResponses?.page
				if (!answer) {
					return inputRequired({
						inputRequests: {
							page: inputRequired.elicitUrl({
								message: 'Finish setup',
								url: 'https://elicit-mcp.test/setup',
							}),
						},
					})
				}
				answers.push(answer)
				return { content: [{ type: 'text' as const, text: 'opened' }] }
			},
		)
		return server
	},
	{ route: '/mcp' },
)
serveFakes([{ origin: ORIGIN_URL, fetch: (request) => handler.fetch(request) }])

const agentWith = (elicitation: 'off' | 'form' | 'url' | 'all') =>
	seedAgent(
		definition({
			tools: { toolSearch: false },
			mcp: {
				servers: [{ name: 'asker', url: `${ORIGIN_URL}/mcp`, approval: 'always', elicitation }],
			},
		}),
	)

const CAPABLE = { [ELICITATION_CLIENT_PARAM]: '1' }

/** The prompts in the newest frame, once it holds `count` of them. */
async function pending(frames: Frame[], count: number) {
	return vi.waitFor(
		() => {
			const last = frames.filter((f) => f.type === 'hare_elicitations').at(-1)
			const list = (last?.pending ?? []) as ElicitationPrompt[]
			expect(last).toBeDefined()
			expect(list).toHaveLength(count)
			return list
		},
		{ timeout: 5000 },
	)
}

describe('HareChat MCP elicitation', () => {
	it('shows a form prompt, refuses a bad answer, and returns a good one to the server', async () => {
		answers.length = 0
		const { ws, frames } = await connect(await agentWith('all'), CAPABLE)
		const { request } = sendChat(ws, 'call:tool_asker_ask_form:{}')
		const [prompt] = await pending(frames, 1)
		expect(prompt).toMatchObject({
			server: 'asker',
			mode: 'form',
			message: 'Who is this for?',
			fields: [{ key: 'name', label: 'Name', type: 'text', required: true }],
		})
		const id = prompt?.id
		// A client that connects now still sees it.
		expect(await call(ws, 'getElicitations')).toMatchObject([{ id }])

		await expect(
			call(ws, 'answerElicitation', [id, { action: 'accept', content: { name: 'x' } }]),
		).rejects.toThrow(/Name/)
		await call(ws, 'answerElicitation', [id, { action: 'accept', content: { name: 'Ada' } }])
		await streamedText(frames, request)
		expect(answers).toEqual([{ action: 'accept', content: { name: 'Ada' } }])
		await pending(frames, 0)
		ws.close()
	})

	it(
		'outlasts the stall watchdog while a call_tool prompt waits',
		{ timeout: 30_000 },
		async () => {
			answers.length = 0
			const agentId = await seedAgent(
				definition({
					loop: { stallTimeoutMs: 10_000 },
					mcp: {
						servers: [
							{ name: 'asker', url: `${ORIGIN_URL}/mcp`, approval: 'always', elicitation: 'form' },
						],
					},
				}),
			)
			const { ws, frames } = await connect(agentId, CAPABLE)
			const input = JSON.stringify({ name: 'tool_asker_ask_form', input: {} })
			const { request } = sendChat(ws, `call:call_tool:${input}`)
			const [prompt] = await pending(frames, 1)
			await new Promise((resolve) => setTimeout(resolve, 11_000))
			await call(ws, 'answerElicitation', [
				prompt?.id,
				{ action: 'accept', content: { name: 'Ada' } },
			])
			await streamedText(frames, request)
			expect(answers).toEqual([{ action: 'accept', content: { name: 'Ada' } }])
			expect(frames.some((f) => f.type === 'cf_agent_use_chat_response' && f.error)).toBe(false)
			ws.close()
		},
	)

	it('shows a url prompt', async () => {
		answers.length = 0
		const { ws, frames } = await connect(await agentWith('url'), CAPABLE)
		const { request } = sendChat(ws, 'call:tool_asker_ask_url:{}')
		const [prompt] = await pending(frames, 1)
		expect(prompt).toMatchObject({ mode: 'url', url: 'https://elicit-mcp.test/setup' })
		await call(ws, 'answerElicitation', [prompt?.id, { action: 'decline' }])
		await streamedText(frames, request)
		expect(answers).toEqual([{ action: 'decline' }])
		ws.close()
	})

	it('cancels without waiting when no connected client can show prompts', async () => {
		answers.length = 0
		const { ws, frames } = await connect(await agentWith('form'))
		await streamedText(frames, sendChat(ws, 'call:tool_asker_ask_form:{}').request)
		expect(answers).toEqual([{ action: 'cancel' }])
		expect(frames.some((f) => f.type === 'hare_elicitations')).toBe(false)
		ws.close()
	})

	it('cancels the prompt when the reply is stopped', async () => {
		answers.length = 0
		const { ws, frames } = await connect(await agentWith('form'), CAPABLE)
		sendChat(ws, 'call:tool_asker_ask_form:{}')
		await pending(frames, 1)
		expect(await call(ws, 'stopReply')).toBe(true)
		await pending(frames, 0)
		// The call was aborted with the turn, so the server never gets to ask again.
		await new Promise((resolve) => setTimeout(resolve, 500))
		await pending(frames, 0)
		expect(answers).toEqual([])
		ws.close()
	})

	it('advertises nothing to a server with elicitation off, so it cannot prompt', async () => {
		answers.length = 0
		const { ws, frames } = await connect(await agentWith('off'), CAPABLE)
		await streamedText(frames, sendChat(ws, 'call:tool_asker_ask_form:{}').request)
		expect(answers).toEqual([])
		expect(frames.some((f) => f.type === 'hare_elicitations')).toBe(false)
		ws.close()
	})
})

describe('ElicitationBroker when a client cannot be told', () => {
	const url = {
		mode: 'url',
		message: 'Finish setup',
		url: 'https://elicit-mcp.test/setup',
	} as const

	function broker() {
		let broken = false
		const instance = new ElicitationBroker({
			canPrompt: () => true,
			publish: () => {
				if (broken) throw new Error('socket closed')
			},
		})
		return { instance, breakPublishing: () => (broken = true) }
	}

	it('still resolves a prompt whose answer cannot be announced', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const { instance, breakPublishing } = broker()
		const reply = instance.ask({ server: 'asker', request: url })
		const [prompt] = instance.list()
		breakPublishing()
		instance.answer(prompt!.id, { action: 'decline' })
		await expect(reply).resolves.toEqual({ action: 'decline' })
		expect(instance.list()).toEqual([])
		log.mockRestore()
	})

	it('still waits for a prompt whose arrival cannot be announced', async () => {
		const log = vi.spyOn(console, 'error').mockImplementation(() => {})
		const { instance, breakPublishing } = broker()
		breakPublishing()
		const reply = instance.ask({ server: 'asker', request: url })
		const [prompt] = instance.list()
		expect(prompt).toBeDefined()
		instance.answer(prompt!.id, { action: 'decline' })
		await expect(reply).resolves.toEqual({ action: 'decline' })
		log.mockRestore()
	})

	it("cancels one call's prompts with a single publish, leaving other calls' alone", async () => {
		const publish = vi.fn()
		const instance = new ElicitationBroker({ canPrompt: () => true, publish })
		const first = instance.ask({ server: 'asker', request: url, owner: 'call-1' })
		const second = instance.ask({ server: 'asker', request: url, owner: 'call-1' })
		const other = instance.ask({ server: 'asker', request: url, owner: 'call-2' })
		publish.mockClear()

		instance.cancel('call-1')
		expect(await first).toEqual({ action: 'cancel' })
		expect(await second).toEqual({ action: 'cancel' })
		expect(publish).toHaveBeenCalledTimes(1)
		expect(instance.list()).toHaveLength(1)

		instance.cancel('nonexistent')
		expect(publish).toHaveBeenCalledTimes(1)

		instance.cancel('call-2')
		expect(await other).toEqual({ action: 'cancel' })
		expect(publish).toHaveBeenCalledTimes(2)
	})
})
