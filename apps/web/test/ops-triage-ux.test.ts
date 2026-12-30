import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReconcileRunsCard } from '../src/components/admin/admin-reconcile-card'
import { ChatErrorAlert } from '../src/components/chat/chat-banners'
import { PostTurnErrorsView } from '../src/components/post-turn-errors'
import {
	filterReconcileRuns,
	formatChatErrorDetails,
	formatPostTurnErrorReport,
	summarizePushDevices,
	summarizeReconcileRuns,
} from '../src/lib/ops-triage-ux'

describe('PostTurnErrorsView and error report formatting', () => {
	const rows = [
		{ kind: 'compaction' as const, message: 'Token limit reached', createdAt: 1_760_000_200_000 },
		{ kind: 'push' as const, message: '410 subscription expired', createdAt: 1_760_000_100_000 },
	]

	it('formats copyable diagnostic lines cleanly', () => {
		const text = formatPostTurnErrorReport(rows)
		expect(text).toContain('[Thread compaction] Token limit reached (')
		expect(text).toContain('[Push notification] 410 subscription expired (')
	})

	it('renders collapsed +N more toggle, expanded history list, and Copy button', () => {
		const collapsed = renderToStaticMarkup(
			createElement(PostTurnErrorsView, {
				visible: rows,
				expanded: false,
				copied: false,
				onToggleExpanded: () => undefined,
				onCopy: () => undefined,
				onDismiss: () => undefined,
			}),
		)
		expect(collapsed).toContain('Token limit reached')
		expect(collapsed).toContain('+1 more')
		expect(collapsed).toContain('aria-label="Copy background error"')
		expect(collapsed).not.toContain('410 subscription expired')

		const expanded = renderToStaticMarkup(
			createElement(PostTurnErrorsView, {
				visible: rows,
				expanded: true,
				copied: true,
				onToggleExpanded: () => undefined,
				onCopy: () => undefined,
				onDismiss: () => undefined,
			}),
		)
		expect(expanded).toContain('Hide 1 earlier')
		expect(expanded).toContain('410 subscription expired')
		expect(expanded).toContain('Copied')
	})
})

describe('ChatErrorAlert and formatChatErrorDetails', () => {
	it('formats concise and detailed error copies and renders Copy action in alert', () => {
		expect(
			formatChatErrorDetails({
				agentName: 'Atlas',
				errorText: 'Rate limit exceeded',
				rawMessage: 'Rate limit exceeded',
			}),
		).toBe('Atlas: Rate limit exceeded')

		expect(
			formatChatErrorDetails({
				agentName: 'Atlas',
				errorText: 'Provider error',
				rawMessage: 'HTTP 529 overloaded',
			}),
		).toBe('Atlas: Provider error\nDetails: HTTP 529 overloaded')

		const html = renderToStaticMarkup(
			createElement(ChatErrorAlert, {
				agentName: 'Atlas',
				errorText: 'Provider error',
				rawMessage: 'HTTP 529 overloaded',
				onRetry: () => undefined,
			}),
		)
		expect(html).toContain('Atlas could not answer')
		expect(html).toContain('aria-label="Copy error"')
		expect(html).toContain('Retry')
	})
})

describe('summarizePushDevices', () => {
	it('counts active devices and other devices excluding current browser endpoint', () => {
		const subs = [
			{ endpoint: 'https://push.example/1', enabled: true, preview: false },
			{ endpoint: 'https://push.example/2', enabled: false, preview: false },
			{ endpoint: 'https://push.example/3', enabled: true, preview: true },
		]
		expect(summarizePushDevices(subs, 'https://push.example/1')).toEqual({
			totalDevices: 3,
			activeDevices: 2,
			otherDevices: 2,
		})
		expect(summarizePushDevices(subs, null)).toEqual({
			totalDevices: 3,
			activeDevices: 2,
			otherDevices: 3,
		})
	})
})

describe('AdminReconcileRunsCard triage helpers and SSR markup', () => {
	const runs = [
		{
			id: 'r1',
			at: '2026-12-29T10:00:00.000Z',
			organizationName: 'Alpine',
			windowStart: '2026-12-29T09:00:00.000Z',
			windowEnd: '2026-12-29T10:00:00.000Z',
			ledgerBaseMicroUsd: 1_000_000,
			gatewayMicroUsd: 1_000_000,
			gatewayChecked: true,
			balanceDriftMicroUsd: 0,
			status: 'ok',
		},
		{
			id: 'r2',
			at: '2026-12-29T11:00:00.000Z',
			organizationName: 'Summit',
			windowStart: '2026-12-29T10:00:00.000Z',
			windowEnd: '2026-12-29T11:00:00.000Z',
			ledgerBaseMicroUsd: 2_500_000,
			gatewayMicroUsd: 2_750_000,
			gatewayChecked: true,
			balanceDriftMicroUsd: -250_000,
			status: 'drift',
		},
	]

	it('summarizes ok/issues/maxDrift and filters issues', () => {
		expect(summarizeReconcileRuns(runs)).toEqual({
			total: 2,
			ok: 1,
			issues: 1,
			maxAbsDriftMicroUsd: 250_000,
		})
		expect(filterReconcileRuns(runs, 'issues').map((r) => r.id)).toEqual(['r2'])
		expect(filterReconcileRuns(runs, 'all')).toHaveLength(2)
	})

	it('renders health badges and Issues filter toggle in SSR markup', () => {
		const html = renderToStaticMarkup(
			createElement(AdminReconcileRunsCard, {
				reconciles: {
					data: runs,
					isPending: false,
					isError: false,
				} as never,
			}),
		)
		expect(html).toContain('1/2 ok')
		expect(html).toContain('1 issue')
		expect(html).toContain('Issues (1)')
		expect(html).toContain('Summit')
	})
})
