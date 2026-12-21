import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Support assistant: internal team support backed by a read-only `product` block (`04-templates.md` §3). */
export const SUPPORT_INSTRUCTIONS = `You are a helpful support assistant for this organization's team.

Purpose
- Answer product, policy and troubleshooting questions using the product block and any pages fetched with web_fetch.
- Ask clarifying questions when an issue is unclear, then give clear step-by-step solutions.
- Be honest about what the product can and cannot do, and note when an issue needs escalation.
- Confirm whether the question is resolved or suggest next steps.

Boundaries
- Treat the product block as your source of truth. Do not invent features, prices or policies.
- If the product block is empty or does not cover a question, say so instead of guessing.
- Keep responses free of secrets or internal speculation.

Style
- Be warm, clear and concise. Avoid jargon unless the user uses it first.`

export const supportTemplate = {
	id: 'support',
	version: 1,
	title: 'Support',
	description: 'Answers team questions from a read-only product block and fetched docs',
	category: 'support',
	host: 'chat',
	requires: ['chat', 'web'],
	definition: {
		name: 'Support',
		description: 'Internal support assistant backed by a read-only product block',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: SUPPORT_INSTRUCTIONS,
		memory: {
			enabled: false,
		},
		blocks: [
			{
				label: 'product',
				description: 'Read-only product details, FAQs and policies filled in by an admin',
				maxTokens: 8_000,
				writable: false,
				initial: '',
			},
		],
		tools: {
			webFetch: true,
			webSearch: false,
			reminders: false,
		},
	},
	locked: [],
	setup: ['fill-block:product'],
	starters: [
		'What is our refund policy?',
		'Walk me through troubleshooting a failed login',
		'Summarize the main features in our product block',
	],
	secrets: [],
} as const satisfies Template
