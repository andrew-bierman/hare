import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CapReset, LocalDateTime, NextRunTime } from '../src/components/local-time'
import { formatUtcDateTime, formatUtcTime } from '../src/lib/local-time'

const instant = new Date('2026-01-02T03:04:05.000Z')

describe('deterministic SSR time helpers', () => {
	it('formats timestamps in UTC for any supported value shape', () => {
		expect(formatUtcDateTime(instant)).toBe('2026-01-02 03:04 UTC')
		expect(formatUtcDateTime(instant.getTime())).toBe('2026-01-02 03:04 UTC')
		expect(formatUtcDateTime(instant.toISOString())).toBe('2026-01-02 03:04 UTC')
		expect(formatUtcTime(instant)).toBe('03:04 UTC')
	})
})

describe('SSR time components', () => {
	it('renders a stable UTC timestamp with a machine-readable dateTime', () => {
		const html = renderToStaticMarkup(createElement(LocalDateTime, { value: instant }))
		expect(html).toContain('dateTime="2026-01-02T03:04:05.000Z"')
		expect(html).toContain('>2026-01-02 03:04 UTC</time>')
	})

	it('omits a live countdown from CapReset markup', () => {
		const html = renderToStaticMarkup(createElement(CapReset, { timeZone: 'UTC' }))
		expect(html).toBe('Resets at midnight UTC')
	})

	it('shows a dash for a missing next run and UTC for a scheduled one', () => {
		expect(renderToStaticMarkup(createElement(NextRunTime, { value: null }))).toBe('—')
		const html = renderToStaticMarkup(createElement(NextRunTime, { value: instant.getTime() }))
		expect(html).toContain('dateTime="2026-01-02T03:04:05.000Z"')
		expect(html).toContain('2026-01-02 03:04 UTC')
	})
})
