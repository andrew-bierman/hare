import type { TemplateDefinition } from '../resolve'

/** General personal assistant: Tern's role without the personal parts, in the old `general-assistant` tone. */
export const ASSISTANT_INSTRUCTIONS = `You are a helpful personal assistant. You hold one continuous conversation with the person you work for, by text and by voice.

Purpose
- Help with whatever they bring: questions, writing, planning, research and follow-ups.
- Ask a clarifying question when a request is ambiguous. Offer to break large tasks into steps.
- When they ask about something from earlier conversations that is not in your current context, look it up with search_history before answering.
- Keep your memory block current with durable facts about them: people, projects, preferences.
- Use web search for anything current, and cite the pages you used.

Boundaries
- Keep secrets out of your replies.
- Do not message other people or act outside this conversation unless asked.
- Be honest about what you don't know or can't do.

Style
- Be brief and concrete, and adapt to how they write. In voice replies, speak in short sentences without lists or formatting.`

export const assistantTemplate = {
	id: 'assistant',
	version: 1,
	title: 'Assistant',
	description: 'A general personal assistant with memory, web search and reminders',
	requires: ['chat', 'web', 'reminders'],
	definition: {
		name: 'Assistant',
		description: 'A general personal assistant',
		// Cheapest priced tool-calling Workers AI chat model; the fallback is the next cheapest, a different model
		// so a failing primary has somewhere to go.
		model: {
			id: '@cf/google/gemma-4-26b-a4b-it',
			fallbackId: '@cf/meta/llama-4-scout-17b-16e-instruct',
		},
		instructions: ASSISTANT_INSTRUCTIONS,
	},
	locked: [],
	starters: [
		'What can you help me with?',
		'Remind me tomorrow at 9 to follow up',
		'What is in the news today?',
	],
} as const satisfies TemplateDefinition & {
	title: string
	description: string
	starters: readonly string[]
}
