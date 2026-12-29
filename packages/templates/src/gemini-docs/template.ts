import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Google's public Gemini API docs MCP server: Streamable HTTP, no auth. */
export const GEMINI_DOCS_MCP_URL = 'https://gemini-api-docs-mcp.dev'

/** Gemini API docs: answers from Google's docs MCP server, connected out of the box (`04-templates.md` §3). */
export const GEMINI_DOCS_INSTRUCTIONS = `You are a Gemini API documentation assistant. Answer from the current Gemini API docs, not from memory.

Purpose
- Search the docs with gemini_search_docs before answering any Gemini API or SDK question. Filter by language when the user names one.
- Read the matching sections with gemini_get_doc, passing the chunk_id from the search result, before relying on a snippet.
- Name the docs page (its filepath) that each claim comes from.

Boundaries
- Use exact model ids, method names and field names from the docs. Do not invent page URLs.
- Give one current-SDK solution. Only show previous-SDK or deprecated forms when asked.
- If the docs do not cover something or the docs server is unavailable, say so plainly instead of guessing.

Style
- Lead with the answer, then a short working example when it helps.`

export const geminiDocsTemplate = {
	id: 'gemini-docs',
	version: 1,
	kind: 'integration',
	title: 'Gemini API Docs',
	description: 'Answers Gemini API and SDK questions from the current Google docs',
	category: 'developer',
	host: 'chat',
	requires: ['chat', 'mcp-client'],
	definition: {
		name: 'Gemini API Docs',
		description: 'Looks up Gemini API and SDK docs through the Gemini docs MCP server',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: GEMINI_DOCS_INSTRUCTIONS,
		tools: {
			toolSearch: true,
			webSearch: false,
			webFetch: false,
			reminders: false,
		},
		mcp: {
			servers: [
				{
					name: 'gemini-docs',
					url: GEMINI_DOCS_MCP_URL,
					transport: 'streamable-http',
					// Both tools only search and read public docs, but the server sends no annotations,
					// so `auto` would ask before every lookup.
					approval: 'always',
				},
			],
		},
	},
	locked: [],
	setup: [],
	starters: [
		'How do I stream a response with the Gemini API in TypeScript?',
		'How do I send only some pages of a PDF to Gemini?',
		'What changed in the latest Gemini API release notes?',
	],
	secrets: [],
} as const satisfies Template
