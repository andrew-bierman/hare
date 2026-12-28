import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AgentWebhooks } from '../src/components/agent-webhooks'
import { ScheduleRunFields, SchedulesEditor } from '../src/components/schedules-section'
import { agentWebhookQuery } from '../src/lib/agent-webhooks'
import type { ScheduledTaskRow } from '../src/lib/hare-chat'
import { workflowChange } from '../src/lib/schedules-ui'

const LIST_KEY = ['hare-chat', 'agent-1', 'listScheduledTasks']

vi.mock('@/lib/hare-chat', () => ({
	useHareAgent: () => ({ agentId: 'agent-1', agent: { stub: {} } }),
}))
vi.mock('@/lib/hare-chat-helpers', () => ({
	callQuery: () => ({ queryKey: LIST_KEY, queryFn: () => [] }),
}))
// Radix Select renders its items only once opened, which static markup never does.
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

const task: ScheduledTaskRow = {
	id: 'task-1',
	name: 'Morning brief',
	prompt: 'Brief me.',
	schedule: 'every day at 09:00',
	timezone: 'UTC',
	enabled: true,
	nextRunAt: null,
	lastRunAt: null,
	lastError: null,
}

function renderEditor(options: { tasks: ScheduledTaskRow[]; workflows: string[] }) {
	const client = new QueryClient()
	client.setQueryData(LIST_KEY, options.tasks)
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client },
			createElement(SchedulesEditor, {
				canEdit: true,
				maxPerAgent: 5,
				minIntervalMinutes: 15,
				defaultTimezone: 'UTC',
				workflows: options.workflows,
			}),
		),
	)
}

const renderFields = (options: { workflows: string[]; workflow: string | null }) =>
	renderToStaticMarkup(
		createElement(ScheduleRunFields, {
			...options,
			prompt: '',
			onWorkflowChange: () => undefined,
			onPromptChange: () => undefined,
		}),
	)

describe('scheduled task workflows', () => {
	it('should show no workflow UI when the agent has none, whatever the backend version', () => {
		const older = renderEditor({ tasks: [task], workflows: [] })
		expect(older).toContain('Morning brief')
		expect(older).toContain('>Prompt</label>')
		expect(older).not.toMatch(/workflow|Chat reply/i)
		expect(renderEditor({ tasks: [{ ...task, workflow: null }], workflows: [] })).toBe(older)
	})

	it('should offer a chat reply first and name the workflow of a task that has one', () => {
		const html = renderEditor({ tasks: [{ ...task, workflow: 'digest' }], workflows: ['digest'] })
		expect(html).toContain('UTC · workflow: digest')
		expect(html).toMatch(/data-selected="__chat__".*Chat reply.*digest/)
		expect(html).toContain('>Prompt</label>')
	})

	it('should label the prompt as input once a workflow is chosen', () => {
		const html = renderFields({ workflows: ['digest'], workflow: 'digest' })
		expect(html).toContain('data-selected="digest"')
		expect(html).toContain('>Workflow input</label>')
	})

	it('should keep showing a saved workflow the agent no longer has', () => {
		const html = renderFields({ workflows: [], workflow: 'retired' })
		expect(html).toContain('data-selected="retired"')
		expect(html).toContain('Chat reply')
	})

	it('should send the workflow only when it changes', () => {
		expect(workflowChange({ chosen: null })).toEqual({})
		expect(workflowChange({ chosen: 'digest' })).toEqual({ workflow: 'digest' })
		expect(workflowChange({ chosen: 'digest', saved: 'digest' })).toEqual({})
		expect(workflowChange({ chosen: null, saved: 'digest' })).toEqual({ workflow: null })
	})
})

describe('webhook description', () => {
	const render = (workflow: string | null) => {
		const client = new QueryClient()
		client.setQueryData(agentWebhookQuery('org-1', 'agent-1').queryKey, {
			configured: false,
		} as never)
		return renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client },
				createElement(AgentWebhooks, {
					orgId: 'org-1',
					agentId: 'agent-1',
					canEdit: true,
					workflow,
				}),
			),
		)
	}

	it('should say what an event starts', () => {
		expect(render(null)).toContain(') to wake this agent in your main thread. Events arriving')
		expect(render('digest')).toContain(') to start the digest workflow, with the event')
		expect(render('digest')).not.toContain('main thread')
	})
})
