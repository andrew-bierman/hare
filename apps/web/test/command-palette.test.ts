import { describe, expect, it } from 'vitest'
import {
	compactModelLabel,
	extractRouteAgentId,
	hasOpenModalDialog,
	isEditableEventTarget,
	KEYBOARD_SHORTCUT_GROUPS,
	MAX_RECENT_AGENTS,
	orderAgentsForSwitcher,
	RECENT_AGENTS_STORAGE_KEY,
	readRecentAgentIds,
	recordRecentAgentId,
	resolveNavigationChord,
	type SwitcherAgent,
} from '../src/lib/command-palette'

function memoryStorage(initial: Record<string, string> = {}) {
	const data = new Map<string, string>(Object.entries(initial))
	return {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => {
			data.set(key, value)
		},
	}
}

describe('command-palette recent agents persistence', () => {
	it('records, deduplicates, isolates by org, and bounds recent agent IDs', () => {
		const storage = memoryStorage()
		expect(readRecentAgentIds('org-a', storage)).toEqual([])

		recordRecentAgentId('org-a', 'agent-1', storage)
		recordRecentAgentId('org-a', 'agent-2', storage)
		recordRecentAgentId('org-a', 'agent-1', storage)
		recordRecentAgentId('org-b', 'agent-9', storage)

		expect(readRecentAgentIds('org-a', storage)).toEqual(['agent-1', 'agent-2'])
		expect(readRecentAgentIds('org-b', storage)).toEqual(['agent-9'])

		for (let i = 0; i < MAX_RECENT_AGENTS + 5; i++) {
			recordRecentAgentId('org-a', `bulk-${i}`, storage)
		}
		const recent = readRecentAgentIds('org-a', storage)
		expect(recent).toHaveLength(MAX_RECENT_AGENTS)
		expect(recent[0]).toBe(`bulk-${MAX_RECENT_AGENTS + 4}`)
	})

	it('recovers gracefully from corrupt or throwing storage', () => {
		const corrupt = memoryStorage({ [RECENT_AGENTS_STORAGE_KEY]: '{bad-json' })
		expect(readRecentAgentIds('org-a', corrupt)).toEqual([])

		const throwing = {
			getItem: () => {
				throw new Error('blocked')
			},
			setItem: () => {
				throw new Error('quota')
			},
		}
		expect(readRecentAgentIds('org-a', throwing)).toEqual([])
		expect(recordRecentAgentId('org-a', 'agent-1', throwing)).toEqual(['agent-1'])
	})
})

describe('orderAgentsForSwitcher', () => {
	const agents: SwitcherAgent[] = [
		{ id: 'paused-a', name: 'Archive Bot', status: 'suspended', modelId: 'openai/gpt-5' },
		{ id: 'zeta', name: 'Zeta', status: 'active', modelId: 'anthropic/claude-sonnet-4-5' },
		{ id: 'alpha', name: 'Alpha', status: 'active', modelId: null },
		{ id: 'beta', name: 'Beta', status: 'active', modelId: 'google/gemini-2.5-pro' },
		{ id: 'current', name: 'Current Agent', status: 'active', modelId: 'openai/gpt-5-mini' },
	]

	it('places current first, then recents in MRU order, then active alpha, then suspended alpha', () => {
		const ordered = orderAgentsForSwitcher(agents, ['zeta', 'paused-a', 'current'], 'current')
		expect(ordered.map((a) => a.id)).toEqual(['current', 'zeta', 'paused-a', 'alpha', 'beta'])
		expect(ordered[0]?.isCurrent).toBe(true)
		expect(ordered[0]?.isRecent).toBe(true)
		expect(ordered[1]?.isCurrent).toBe(false)
		expect(ordered[1]?.isRecent).toBe(true)
		expect(ordered[3]?.isRecent).toBe(false)
	})
})

describe('route & label helpers', () => {
	it('extracts agent IDs from chat, settings, and workflows paths', () => {
		expect(extractRouteAgentId('/chat/ag_123')).toBe('ag_123')
		expect(extractRouteAgentId('/settings/ag_123')).toBe('ag_123')
		expect(extractRouteAgentId('/workflows/ag%20123')).toBe('ag 123')
		expect(extractRouteAgentId('/agents')).toBeNull()
		expect(extractRouteAgentId('/')).toBeNull()
	})

	it('shortens provider-prefixed model IDs cleanly', () => {
		expect(compactModelLabel('anthropic/claude-sonnet-4-5')).toBe('claude-sonnet-4-5')
		expect(compactModelLabel('@cf/meta/llama-3.3-70b')).toBe('llama-3.3-70b')
		expect(compactModelLabel('gpt-5')).toBe('gpt-5')
		expect(compactModelLabel('   ')).toBeNull()
		expect(compactModelLabel(null)).toBeNull()
	})
})

describe('keyboard guard and navigation chords', () => {
	it('detects editable event targets accurately', () => {
		expect(isEditableEventTarget(null)).toBe(false)
		expect(isEditableEventTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
		expect(isEditableEventTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
		expect(isEditableEventTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true)
		expect(
			isEditableEventTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
		).toBe(true)
		expect(
			isEditableEventTarget({
				tagName: 'DIV',
				getAttribute: (name: string) => (name === 'role' ? 'textbox' : null),
			} as unknown as EventTarget),
		).toBe(true)
		expect(
			isEditableEventTarget({
				tagName: 'BUTTON',
				isContentEditable: false,
				getAttribute: () => null,
				closest: () => null,
			} as unknown as EventTarget),
		).toBe(false)
	})

	it('detects open modal dialogs safely', () => {
		expect(hasOpenModalDialog(null)).toBe(false)
		expect(hasOpenModalDialog({ querySelector: () => null })).toBe(false)
		expect(hasOpenModalDialog({ querySelector: () => ({}) as Element })).toBe(true)
	})

	it('resolves two-key g-chords and gates Admin to platform admins', () => {
		expect(resolveNavigationChord('h', false)).toBe('/')
		expect(resolveNavigationChord('A', false)).toBe('/agents')
		expect(resolveNavigationChord('m', false)).toBe('/members')
		expect(resolveNavigationChord('u', false)).toBe('/usage')
		expect(resolveNavigationChord('c', false)).toBe('/connected-apps')
		expect(resolveNavigationChord('s', false)).toBe('/account')
		expect(resolveNavigationChord('d', false)).toBeNull()
		expect(resolveNavigationChord('d', true)).toBe('/admin')
		expect(resolveNavigationChord('z', true)).toBeNull()
	})

	it('exposes structured shortcut groups', () => {
		expect(KEYBOARD_SHORTCUT_GROUPS.map((g) => g.title)).toEqual(['Global', 'Navigation', 'Chat'])
		expect(KEYBOARD_SHORTCUT_GROUPS.every((g) => g.shortcuts.length > 0)).toBe(true)
	})
})
