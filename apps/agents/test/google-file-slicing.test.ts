import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { env } from 'cloudflare:workers'
import { addOrgProviderKey, createDb, deleteOrgProviderKey } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import type { GeminiFileSlicing } from '@hare/definition'
import { getAgentByName } from 'agents'
import {
	convertToModelMessages,
	generateText,
	type ModelMessage,
	type UIMessage,
	wrapLanguageModel,
} from 'ai'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyGeminiFileSlicing, geminiFileSlicingMiddleware } from '../src/google-file-slicing'
import { definition, seedAgent, seedOrg } from './helpers'
import type { HareChat as TestHareChat } from './worker'

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const DATA = 'aGFyZQ=='

type RequestPart = Record<string, unknown> & {
	functionResponse?: { parts?: Array<Record<string, unknown>> }
}

afterEach(() => vi.restoreAllMocks())

/** The parts of the last message in the generateContent request these messages produce. */
async function sentParts(messages: ModelMessage[]): Promise<RequestPart[]> {
	let body: { contents: Array<{ parts: RequestPart[] }> } | undefined
	const google = createGoogleGenerativeAI({
		apiKey: 'test',
		fetch: async (_input, init) => {
			body = JSON.parse(String(init?.body))
			return Response.json({
				candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }],
				usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
			})
		},
	})
	await generateText({
		model: wrapLanguageModel({
			model: google('gemini-3-flash-preview'),
			middleware: geminiFileSlicingMiddleware,
		}),
		messages,
	})
	return body?.contents.at(-1)?.parts ?? []
}

/** A user message as the chat client sends it, with slicing in the file part's provider metadata. */
const upload = (mediaType: string, google: Record<string, unknown>) =>
	convertToModelMessages([
		{
			role: 'user',
			parts: [
				{
					type: 'file',
					mediaType,
					url: `data:${mediaType};base64,${DATA}`,
					providerMetadata: { google },
				},
			],
		},
	] as Array<Omit<UIMessage, 'id'>>)

describe('Gemini file slicing requests', () => {
	it.each<[string, string, GeminiFileSlicing, Record<string, unknown>]>([
		[
			'PDF pages',
			'application/pdf',
			{ start_page: 2, end_page: 4, content_layers: ['page_text'], resolution: 'high' },
			{
				documentMetadata: { startPage: 2, endPage: 4, contentLayers: ['PAGE_TEXT'] },
				mediaResolution: { level: 'MEDIA_RESOLUTION_HIGH' },
			},
		],
		[
			'spreadsheet cells',
			XLSX,
			{ sheet_index: 2, visible_cells: 'A1:D10', content_layers: ['data', 'formulas'] },
			{
				spreadsheetMetadata: {
					sheetIndex: 2,
					visibleCells: 'A1:D10',
					contentLayers: ['DATA', 'FORMULAS'],
				},
			},
		],
		[
			'a video clip',
			'video/mp4',
			{ start_offset: '1.5s', end_offset: '10s', fps: 2, content_layers: ['frames'] },
			{
				mediaProcessing: 'STATIC',
				videoMetadata: {
					startOffset: '1.5s',
					endOffset: '10s',
					fps: 2,
					contentLayers: ['FRAMES'],
				},
			},
		],
		[
			'video resolution without static mode',
			'video/mp4',
			{ resolution: 'low' },
			{ mediaResolution: { level: 'MEDIA_RESOLUTION_LOW' } },
		],
		[
			'an audio clip',
			'audio/mpeg',
			{ start_offset: '60s', end_offset: '150s' },
			{ audioMetadata: { startOffset: '60s', endOffset: '150s' } },
		],
	])('should send %s from an uploaded file', async (_name, mediaType, slicing, expected) => {
		const parts = await sentParts(await upload(mediaType, { file_slicing: slicing }))
		expect(parts).toEqual([{ inlineData: { mimeType: mediaType, data: DATA }, ...expected }])
	})

	it('should slice a file returned by a tool', async () => {
		const parts = await sentParts([
			{ role: 'user', content: 'Read page 14' },
			{
				role: 'assistant',
				content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_report', input: {} }],
			},
			{
				role: 'tool',
				content: [
					{
						type: 'tool-result',
						toolCallId: 'c1',
						toolName: 'read_report',
						output: {
							type: 'content',
							value: [
								{ type: 'text', text: 'report' },
								{
									type: 'file',
									mediaType: 'application/pdf',
									data: { type: 'data', data: DATA },
									providerOptions: {
										google: {
											file_slicing: {
												start_page: 14,
												end_page: 16,
												content_layers: ['page_image'],
											},
										},
									},
								},
							],
						},
					},
				],
			},
		])
		expect(parts[0]?.functionResponse?.parts).toEqual([
			{
				inlineData: { mimeType: 'application/pdf', data: DATA },
				documentMetadata: { startPage: 14, endPage: 16, contentLayers: ['PAGE_IMAGE'] },
			},
		])
	})

	it('should send the whole file and warn when slicing is invalid', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
		const parts = await sentParts(
			await upload('application/pdf', { file_slicing: { start_page: 5, end_page: 1 } }),
		)
		expect(parts).toEqual([{ inlineData: { mimeType: 'application/pdf', data: DATA } }])
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('start_page is after end_page'))
	})

	it("should keep the provider's own options over slicing", async () => {
		const parts = await sentParts(
			await upload('application/pdf', {
				file_slicing: { start_page: 2, resolution: 'low' },
				documentMetadata: { startPage: 9 },
			}),
		)
		expect(parts[0]).toMatchObject({
			documentMetadata: { startPage: 9 },
			mediaResolution: { level: 'MEDIA_RESOLUTION_LOW' },
		})
	})

	it('returns the original prompt reference unchanged when no file part requests slicing', () => {
		const prompt = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hello' }] }]
		expect(applyGeminiFileSlicing(prompt)).toBe(prompt)
	})
})

describe('Gemini file slicing in an agent turn', () => {
	const KEK = 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8='
	const pdf = {
		type: 'file',
		mediaType: 'application/pdf',
		data: { type: 'data', data: DATA },
		providerOptions: { google: { file_slicing: { start_page: 2 } } },
	}

	/** The vendor request body one turn sends with the org's own key. */
	async function turnBody(provider: 'google' | 'anthropic', model: string) {
		await seedOrg()
		const db = createDb(env.DB)
		await addOrgProviderKey(db, {
			organizationId: 'org-1',
			provider,
			plaintext: 'test-key',
			kek: KEK,
		})
		try {
			const agentId = await seedAgent(definition({ model: { id: model } }))
			const stub = await getAgentByName(
				env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
				connectInstanceName(agentId, 'user-1'),
			)
			const result = await stub.productionTurnRequestForTest('turn-test', [pdf])
			expect(result.error).toBeUndefined()
			return result.runs[0]?.body ?? ''
		} finally {
			// Keys are org-1 state shared with other test files.
			await deleteOrgProviderKey(db, { organizationId: 'org-1', provider })
		}
	}

	it('should slice on a google leg', async () => {
		const body = JSON.parse(await turnBody('google', 'google/test-gemini'))
		expect(body.contents[0].parts[0].documentMetadata).toEqual({ startPage: 2 })
	})

	it('should send other vendors the plain file', async () => {
		const body = await turnBody('anthropic', 'anthropic/test-claude')
		expect(body).toContain(DATA)
		expect(body).not.toMatch(/file_slicing|startPage/)
	})
})
