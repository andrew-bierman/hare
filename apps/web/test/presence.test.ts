import type { UIMessage } from 'ai'
import { describe, expect, it } from 'vitest'
import { doneLine, plainActivity } from '../src/lib/plain-activity'
import { nextDelight, threadPresence } from '../src/lib/presence'
import { callPresence } from '../src/lib/voice-call'

const reply = (...parts: unknown[]) => ({ id: 'a', role: 'assistant', parts }) as UIMessage
const search = (state: string) => ({ type: 'tool-web_search', toolCallId: 't', state, input: {} })
const quiet = { busy: false, failed: false, connected: true, readingAloud: false }

describe('threadPresence', () => {
	it('puts a question for the member ahead of everything else', () => {
		const last = reply(search('approval-requested'))
		expect(threadPresence({ ...quiet, last, busy: true, failed: true })).toEqual({
			state: 'approval',
			activity: 'search the web',
		})
	})

	it('follows a turn from waiting, to a tool, to the answer, to rest', () => {
		const busy = { ...quiet, busy: true }
		expect(threadPresence({ ...busy, last: undefined }).state).toBe('thinking')
		expect(threadPresence({ ...busy, last: reply(search('input-available')) })).toEqual({
			state: 'tool',
			activity: 'Searching the web',
		})
		const answering = reply(search('output-available'), { type: 'text', text: 'Here' })
		expect(threadPresence({ ...busy, last: answering }).state).toBe('speaking')
		expect(threadPresence({ ...quiet, last: answering }).state).toBe('idle')
	})

	it('shows failure and a lost connection', () => {
		expect(threadPresence({ ...quiet, last: undefined, failed: true }).state).toBe('error')
		expect(threadPresence({ ...quiet, last: undefined, connected: false }).state).toBe('asleep')
	})
})

describe('callPresence', () => {
	const voice = { status: 'listening' as const, isMuted: false }

	it('keeps the thread tool and approval states during a call', () => {
		const thread = { state: 'approval' as const, activity: 'use a browser' }
		expect(callPresence({ phase: 'in-call', voice, thread })).toEqual(thread)
	})

	it('rests while muted, unless the agent is still talking', () => {
		const muted = { status: 'listening' as const, isMuted: true }
		expect(callPresence({ phase: 'in-call', voice: muted }).state).toBe('asleep')
		expect(
			callPresence({ phase: 'in-call', voice: { status: 'speaking', isMuted: true } }).state,
		).toBe('speaking')
	})
})

describe('plain activity', () => {
	it('never shows a built-in tool name', () => {
		expect(plainActivity({ name: 'execute', title: 'execute' }).done).toBe('Worked it out')
		expect(plainActivity({ name: 'browser_search', title: 'browser search' }).doing).toBe(
			'Using a browser',
		)
	})

	it('joins the first two things done', () => {
		expect(doneLine([])).toBe('Thought it through')
		expect(
			doneLine(['Searched the web', 'Searched the web', 'Read a file', 'Set a reminder']),
		).toBe('Searched the web, read a file and more')
	})
})

describe('nextDelight', () => {
	it('celebrates only when an active reply finishes cleanly', () => {
		expect(nextDelight('thinking', 'idle')).toBe(true)
		expect(nextDelight('tool', 'idle')).toBe(true)
		expect(nextDelight('speaking', 'idle')).toBe(true)
	})

	it('skips mount, stopped replies, errors, and non-active transitions', () => {
		expect(nextDelight(undefined, 'idle')).toBe(false)
		expect(nextDelight('speaking', 'idle', true)).toBe(false)
		expect(nextDelight('speaking', 'error')).toBe(false)
		expect(nextDelight('asleep', 'idle')).toBe(false)
		expect(nextDelight('idle', 'idle')).toBe(false)
		expect(nextDelight('approval', 'idle')).toBe(false)
	})
})
