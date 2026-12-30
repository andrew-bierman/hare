import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { type AgentVersionSummary, AgentVersionsView } from '../src/components/agent-versions'

const versions: AgentVersionSummary[] = [
	{
		id: 'ver_3',
		number: 3,
		createdAt: '2026-12-03T10:00:00.000Z',
		createdBy: { id: 'user_1', name: 'Ada Lovelace' },
		active: true,
	},
	{
		id: 'ver_2',
		number: 2,
		createdAt: '2026-12-02T10:00:00.000Z',
		createdBy: { id: 'user_gone', name: null },
		active: false,
	},
	{
		id: 'ver_1',
		number: 1,
		createdAt: '2026-12-01T10:00:00.000Z',
		createdBy: null,
		active: false,
	},
]

const render = (props: {
	canRestore: boolean
	nextBefore?: number | null
	list?: typeof versions
}) =>
	renderToStaticMarkup(
		createElement(AgentVersionsView, {
			versions: props.list ?? versions,
			nextBefore: props.nextBefore ?? null,
			canRestore: props.canRestore,
			onRestore: () => {},
			onLoadOlder: () => {},
		}),
	)

/** The markup of each `<li>` row, in order. */
const rows = (html: string) => html.match(/<li[\s\S]*?<\/li>/g) ?? []

describe('AgentVersionsView', () => {
	it('lists versions newest first with date, author and a single active badge', () => {
		const [third, second, first, ...rest] = rows(render({ canRestore: true }))
		expect(rest).toEqual([])

		expect(third).toContain('Version 3')
		expect(third).toContain('Active')
		expect(third).toContain('Ada Lovelace')
		expect(third).toContain('<time dateTime="2026-12-03T10:00:00.000Z">2026-12-03 10:00 UTC</time>')

		expect(second).toContain('Version 2')
		expect(second).not.toContain('Active')
		expect(first).toContain('Version 1')
		expect(first).not.toContain('Active')
	})

	it('shows Unknown when the author is unrecorded or their account is gone', () => {
		const [third, second, first] = rows(render({ canRestore: true }))
		expect(third).not.toContain('Unknown')
		expect(second).toContain('Unknown')
		expect(first).toContain('Unknown')
	})

	it('offers restore to admins on inactive rows only, named by version number', () => {
		const [third, second, first] = rows(render({ canRestore: true }))
		expect(third).not.toContain('<button')
		expect(second).toMatch(/<button[^>]*>.*Restore version 2<\/button>/)
		expect(first).toMatch(/<button[^>]*>.*Restore version 1<\/button>/)
	})

	it('offers no restore control to members who cannot administer the agent', () => {
		const html = render({ canRestore: false })
		expect(rows(html)).toHaveLength(3)
		expect(html).not.toContain('Restore')
		expect(html).not.toContain('<button')
	})

	it('shows Load older only while an older page remains', () => {
		expect(render({ canRestore: false })).not.toContain('Load older')
		const paged = render({ canRestore: false, nextBefore: 1 })
		expect(paged).toContain('Load older')
		expect(paged).toContain('aria-label="Load versions older than version 1"')
	})

	it('says so when the agent has no versions', () => {
		const html = render({ canRestore: true, list: [] })
		expect(rows(html)).toEqual([])
		expect(html).toContain('no saved versions yet')
	})
})
