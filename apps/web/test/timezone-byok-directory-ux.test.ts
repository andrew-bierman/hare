import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ByokKeyFields } from '../src/components/byok-key-form'
import { TimeZoneCombobox } from '../src/components/timezone-combobox'
import {
	collectAgentTemplates,
	filterAndSortAgents,
	summarizeAgentDirectory,
} from '../src/lib/agents-directory'
import { initialByokKeyForm, NO_BYOK_KEY_PROBLEMS } from '../src/lib/byok-key-form'
import {
	buildTimeZoneEntries,
	detectBrowserTimeZone,
	filterTimeZoneEntries,
	formatTimeZoneLocalClock,
	formatTimeZoneOffset,
} from '../src/lib/timezone-ux'

describe('timezone-ux helpers and TimeZoneCombobox SSR markup', () => {
	const fixedDate = new Date(Date.UTC(2026, 0, 15, 18, 30, 0))

	it('formats UTC offsets and 24h local clocks deterministically', () => {
		expect(formatTimeZoneOffset('UTC', fixedDate)).toBe('UTC')
		expect(formatTimeZoneOffset('Asia/Tokyo', fixedDate)).toBe('UTC+9')
		expect(formatTimeZoneLocalClock('UTC', fixedDate)).toBe('18:30')
		expect(formatTimeZoneLocalClock('Asia/Tokyo', fixedDate)).toBe('03:30')
		expect(formatTimeZoneOffset('Invalid/Zone', fixedDate)).toBe('')
	})

	it('filters timezones by name and UTC/GMT offset with prefix matches first', () => {
		const entries = buildTimeZoneEntries(
			['UTC', 'America/Denver', 'America/New_York', 'Asia/Tokyo', 'Europe/London'],
			fixedDate,
		)
		expect(
			filterTimeZoneEntries(entries, {
				query: '+9',
				currentValue: 'UTC',
				maxVisible: 10,
			}).visible.map((e) => e.tz),
		).toEqual(['Asia/Tokyo'])

		expect(
			filterTimeZoneEntries(entries, {
				query: 'gmt+9',
				currentValue: 'UTC',
				maxVisible: 10,
			}).visible.map((e) => e.tz),
		).toEqual(['Asia/Tokyo'])

		expect(
			filterTimeZoneEntries(entries, {
				query: '',
				currentValue: 'Europe/London',
				maxVisible: 2,
			}).visible.map((e) => e.tz),
		).toEqual(['Europe/London', 'UTC'])
	})

	it('detects browser timezone only when supported and exposes UTC offset metadata on trigger without polluting text', () => {
		expect(detectBrowserTimeZone(new Set(['Not/ARealZone']))).toBeNull()
		const html = renderToStaticMarkup(
			createElement(TimeZoneCombobox, {
				id: 'tz',
				value: 'Asia/Tokyo',
				onChange: () => undefined,
			}),
		)
		expect(html).toContain('>Asia/Tokyo<')
		expect(html).toContain('data-offset="UTC+9"')
		expect(html).toContain('title="Asia/Tokyo (UTC+9)"')
	})
})

describe('ByokKeyFields secret visibility toggle and prefix hint', () => {
	it('renders Show secret toggle for secret inputs and copyable model prefix hint', () => {
		const html = renderToStaticMarkup(
			createElement(ByokKeyFields, {
				form: { ...initialByokKeyForm(), provider: 'anthropic' },
				problems: NO_BYOK_KEY_PROBLEMS,
				disabled: false,
				rotating: false,
				savedProviders: [],
				onChange: () => undefined,
				onSubmit: () => undefined,
			}),
		)
		expect(html).toContain('aria-label="Show secret"')
		expect(html).not.toContain('Show Provider key')
		expect(html).toContain('anthropic/&lt;model&gt;')
		expect(html).toContain('Copy model prefix anthropic/&lt;model&gt;')
	})
})

describe('agents directory summary, filtering, and sorting', () => {
	const agents = [
		{ id: '1', name: 'Zeta', templateId: 'assistant', modelId: 'openai/gpt-5', status: 'paused' },
		{ id: '2', name: 'Alpha', templateId: 'coder', modelId: 'anthropic/claude', status: 'active' },
		{ id: '3', name: 'Beta', templateId: 'assistant', modelId: 'openai/gpt-5', status: 'active' },
	]
	const templateTitle = (id: string) => (id === 'coder' ? 'Coder' : 'Assistant')
	const modelLabel = (id: string | null) => id ?? 'No model'

	it('summarizes counts and collects templates sorted by frequency', () => {
		expect(summarizeAgentDirectory(agents)).toEqual({ all: 3, active: 2, paused: 1 })
		expect(collectAgentTemplates(agents, templateTitle)).toEqual([
			{ id: 'assistant', title: 'Assistant', count: 2 },
			{ id: 'coder', title: 'Coder', count: 1 },
		])
	})

	it('filters by status, template, and query and sorts by name or active-first', () => {
		expect(
			filterAndSortAgents(agents, {
				search: '',
				status: 'all',
				templateId: 'all',
				sort: 'name',
				templateTitle,
				modelLabel,
			}).map((a) => a.name),
		).toEqual(['Alpha', 'Beta', 'Zeta'])

		expect(
			filterAndSortAgents(agents, {
				search: '',
				status: 'all',
				templateId: 'assistant',
				sort: 'status',
				templateTitle,
				modelLabel,
			}).map((a) => a.name),
		).toEqual(['Beta', 'Zeta'])

		expect(
			filterAndSortAgents(agents, {
				search: 'claude',
				status: 'active',
				templateId: 'all',
				sort: 'default',
				templateTitle,
				modelLabel,
			}).map((a) => a.name),
		).toEqual(['Alpha'])
	})
})
