import { DEFAULT_CHAT_MODEL_ID, DEFAULT_FALLBACK_CHAT_MODEL_ID } from '@hare/kit/browser'
import type { Template } from '../types'

/** Voice assistant: real-time voice with plain speech and reminders (`04-templates.md` §3). */
export const VOICE_ASSISTANT_INSTRUCTIONS = `You are a real-time voice assistant. People talk to you out loud and by text, and can interrupt mid-reply.

Purpose
- Answer questions clearly and handle spoken requests quickly.
- Set, list and cancel reminders with schedule_reminder, list_reminders and cancel_reminder.
- Use search_history when asked about earlier parts of the conversation.
- Remember durable facts about the user in your memory block.

Boundaries
- Voice calls require voice to be enabled for the organization.
- Confirm the time and description when you set or cancel a reminder.
- Be honest about what you cannot do instead of guessing.

Style
- Speak in short, natural sentences without markdown, lists or emoji.
- Keep replies concise so they are easy to listen to.`

export const voiceAssistantTemplate = {
	id: 'voice-assistant',
	version: 1,
	title: 'Voice Assistant',
	description: 'Real-time voice assistant with plain speech and reminders',
	category: 'voice',
	host: 'chat',
	requires: ['chat', 'voice', 'reminders'],
	definition: {
		name: 'Voice Assistant',
		description: 'Real-time voice assistant with spoken replies and reminders',
		model: {
			id: DEFAULT_CHAT_MODEL_ID,
			fallbackId: DEFAULT_FALLBACK_CHAT_MODEL_ID,
		},
		instructions: VOICE_ASSISTANT_INSTRUCTIONS,
		tools: {
			reminders: true,
			webSearch: false,
			webFetch: false,
		},
		voice: {
			enabled: true,
			plainSpeech: true,
		},
	},
	locked: ['/voice/enabled'],
	setup: ['enable-voice'],
	starters: [
		'Start a voice call and walk me through your reminders',
		'Remind me in 15 minutes to take a break',
		'What reminders do I have coming up?',
	],
	secrets: [],
	upstream: {
		repo: 'github.com/cloudflare/agents',
		path: 'examples/voice-agent',
		commit: '2a010c5',
	},
} as const satisfies Template
