import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ScheduleForm } from '../src/components/schedule-form'
import { SchedulesEditor } from '../src/components/schedules-section'
import type { ScheduledTaskRow } from '../src/lib/hare-chat'
import {
	buildSchedulePresets,
	duplicatedScheduleName,
	filterSchedules,
	summarizeSchedules,
	validateAndPreviewSchedule,
} from '../src/lib/schedules-ui'

const LIST_KEY = ['hare-chat', 'agent-1', 'listScheduledTasks']

vi.mock('@/lib/hare-chat', () => ({
	useHareAgent: () => ({ agentId: 'agent-1', agent: { stub: {} } }),
}))
vi.mock('@/lib/hare-chat-helpers', () => ({
	callQuery: () => ({ queryKey: LIST_KEY, queryFn: () => [] }),
}))
vi.mock('@/components/ui/select', async () => {
	const { createElement } = await import('react')
	const box = ({ children }: { children?: ReactNode }) => createElement('div', null, children)
	return {
		Select: ({ value, children }: { value: string; children?: ReactNode }) =>
			createElement('div', { 'data-selected': value }, children),
		SelectContent: box,
		SelectItem: box,
		SelectTrigger: box,
		SelectValue: () => null,
	}
})

describe('schedule presets and live validation preview', () => {
	it('adapts interval presets to minIntervalMinutes', () => {
		expect(buildSchedulePresets(5)[0]).toEqual({
			label: 'Every 15m',
			expression: 'every 15 minutes',
		})
		expect(buildSchedulePresets(30)[0]).toEqual({
			label: 'Every 30m',
			expression: 'every 30 minutes',
		})
		expect(buildSchedulePresets(60)[0]).toEqual({
			label: 'Hourly',
			expression: 'every 1 hour',
		})
	})

	it('validates min-interval limits and builds readable cadence previews', () => {
		expect(
			validateAndPreviewSchedule({ expression: 'every 5 minutes', minIntervalMinutes: 15 }).error,
		).toContain('15 minutes')

		expect(
			validateAndPreviewSchedule({
				expression: 'every 30 minutes',
				minIntervalMinutes: 15,
			}),
		).toEqual({
			error: null,
			preview: 'Repeats every 30 minutes',
			usesInlineTimezone: false,
		})

		expect(
			validateAndPreviewSchedule({
				expression: 'every weekday at 09:00',
				minIntervalMinutes: 15,
				timezone: 'America/Denver',
			}),
		).toEqual({
			error: null,
			preview: 'Runs Mon–Fri at 09:00 (America/Denver)',
			usesInlineTimezone: false,
		})

		expect(
			validateAndPreviewSchedule({
				expression: 'every week on mon,thu at 18:30 in Europe/London',
				minIntervalMinutes: 15,
				timezone: 'UTC',
			}),
		).toEqual({
			error: null,
			preview: 'Runs weekly on Mon, Thu at 18:30 (timezone inline)',
			usesInlineTimezone: true,
		})

		expect(
			validateAndPreviewSchedule({
				expression: 'every day at 25:99',
				minIntervalMinutes: 15,
			}).error,
		).toContain('Invalid time')
	})

	it('summarizes health counts, filters by error/status/query, and formats copy names', () => {
		const rows: ScheduledTaskRow[] = [
			{
				id: '1',
				name: 'Morning brief',
				prompt: 'Summarize inbox',
				schedule: 'every day at 09:00',
				timezone: 'UTC',
				enabled: true,
				nextRunAt: null,
				lastRunAt: null,
				lastError: null,
			},
			{
				id: '2',
				name: 'Hourly alert',
				prompt: 'Check error rates',
				schedule: 'every 1 hour',
				timezone: 'UTC',
				enabled: false,
				nextRunAt: null,
				lastRunAt: null,
				lastError: 'HTTP 503 upstream',
			},
		]
		expect(summarizeSchedules(rows)).toEqual({
			total: 2,
			active: 1,
			paused: 1,
			failing: 1,
		})
		expect(filterSchedules(rows, { search: '', status: 'error' }).map((r) => r.id)).toEqual(['2'])
		expect(filterSchedules(rows, { search: '503', status: 'all' }).map((r) => r.id)).toEqual(['2'])
		expect(filterSchedules(rows, { search: '', status: 'active' }).map((r) => r.id)).toEqual(['1'])
		expect(duplicatedScheduleName('Morning brief')).toBe('Morning brief (copy)')
		expect(duplicatedScheduleName('Morning brief (copy)')).toBe('Morning brief (copy) 2')
	})
})

describe('SchedulesEditor & ScheduleForm SSR markup', () => {
	it('renders capacity summary, error filter pill, prompt preview, Duplicate action, and presets', () => {
		const client = new QueryClient()
		client.setQueryData(LIST_KEY, [
			{
				id: 'task-1',
				name: 'Morning brief',
				prompt: 'Summarize overnight alerts and PRs.',
				schedule: 'every weekday at 09:00',
				timezone: 'UTC',
				enabled: true,
				nextRunAt: null,
				lastRunAt: null,
				lastError: 'Upstream timeout',
			},
			{
				id: 'task-2',
				name: 'Nightly rollup',
				prompt: 'Compile daily spend.',
				schedule: 'every day at 22:00',
				timezone: 'UTC',
				enabled: false,
				nextRunAt: null,
				lastRunAt: null,
				lastError: null,
			},
		] satisfies ScheduledTaskRow[])

		const html = renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client },
				createElement(SchedulesEditor, {
					canEdit: true,
					maxPerAgent: 5,
					minIntervalMinutes: 15,
					defaultTimezone: 'UTC',
					workflows: [],
				}),
			),
		)
		expect(html).toContain('2 / 5 schedules')
		expect(html).toContain('1 active')
		expect(html).toContain('1 paused')
		expect(html).toContain('1 error')
		expect(html).toContain('Errors (1)')
		expect(html).toContain('Summarize overnight alerts and PRs.')
		expect(html).toContain('Duplicate Morning brief')
		expect(html).toContain('Every 15m')
		expect(html).toContain('Weekdays 09:00')
		expect(html).not.toMatch(/workflow|Chat reply/i)
	})

	it('renders capacity notice and live schedule validation preview in ScheduleForm', () => {
		const html = renderToStaticMarkup(
			createElement(ScheduleForm, {
				nameInputRef: { current: null },
				name: 'Fast poll',
				onNameChange: () => undefined,
				workflows: [],
				workflow: null,
				onWorkflowChange: () => undefined,
				prompt: 'Check status',
				onPromptChange: () => undefined,
				scheduleExpr: 'every 5 minutes',
				onScheduleExprChange: () => undefined,
				timezone: 'UTC',
				onTimezoneChange: () => undefined,
				defaultTimezone: 'UTC',
				minIntervalMinutes: 15,
				maxPerAgent: 2,
				atCapacity: true,
				editingId: null,
				saving: false,
				onSubmit: () => undefined,
				onCancelEdit: () => undefined,
			}),
		)
		expect(html).toContain('At limit (2/2)')
		expect(html).toContain('at least every 15 minutes')
	})
})
