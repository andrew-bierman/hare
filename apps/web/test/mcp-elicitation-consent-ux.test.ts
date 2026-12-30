import type { ElicitationPrompt } from '@hare/definition'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ElicitationPromptView } from '../src/components/elicitation-prompts'
import {
	classifyMcpScopeRisk,
	countElicitationFieldProgress,
	formatElicitationExpiry,
} from '../src/lib/mcp-consent-ux'
import { ConsentScopeList } from '../src/routes/oauth/consent'

describe('formatElicitationExpiry and countElicitationFieldProgress', () => {
	it('formats upcoming, urgent, expired, and missing expiration timestamps', () => {
		const now = 1_700_000_000_000
		expect(formatElicitationExpiry(0, now)).toEqual({
			hasExpiry: false,
			expired: false,
			urgent: false,
			label: null,
		})
		expect(formatElicitationExpiry(now + 135_000, now)).toEqual({
			hasExpiry: true,
			expired: false,
			urgent: false,
			label: 'Expires in 2m 15s',
		})
		expect(formatElicitationExpiry(now + 20_000, now)).toEqual({
			hasExpiry: true,
			expired: false,
			urgent: true,
			label: 'Expires in 20s',
		})
		expect(formatElicitationExpiry(now - 1_000, now)).toEqual({
			hasExpiry: true,
			expired: true,
			urgent: true,
			label: 'Expired',
		})
	})

	it('tracks filled vs total required fields in elicitation drafts', () => {
		const fields = [
			{ key: 'project', label: 'Project', type: 'text' as const, required: true },
			{ key: 'confirm', label: 'Confirm', type: 'boolean' as const, required: true },
			{ key: 'tags', label: 'Tags', type: 'multiselect' as const, required: true, options: [] },
			{ key: 'note', label: 'Note', type: 'text' as const, required: false },
		]
		expect(
			countElicitationFieldProgress(fields, {
				project: 'hare',
				confirm: false,
				tags: [],
			}),
		).toEqual({ total: 4, requiredTotal: 3, requiredFilled: 2 })
	})
})

describe('classifyMcpScopeRisk and SSR markup', () => {
	it('classifies standard Hare MCP scopes and custom scopes accurately', () => {
		expect(classifyMcpScopeRisk('hare:read')).toEqual({ level: 'read', badgeLabel: 'Read-only' })
		expect(classifyMcpScopeRisk('hare:write')).toEqual({
			level: 'write',
			badgeLabel: 'Write access',
		})
		expect(classifyMcpScopeRisk('hare:admin')).toEqual({
			level: 'admin',
			badgeLabel: 'Admin access',
		})
		expect(classifyMcpScopeRisk('custom:foo')).toEqual({
			level: 'custom',
			badgeLabel: 'Custom scope',
		})
	})

	it('renders ElicitationPromptView with queue position, expiry badge, and required progress', () => {
		const now = 1_700_000_000_000
		const prompt: ElicitationPrompt = {
			id: 'el_1',
			server: 'linear',
			mode: 'form',
			message: 'Choose target team',
			expiresAt: now + 90_000,
			fields: [
				{ key: 'team', label: 'Team', type: 'text', required: true, default: 'ENG' },
				{ key: 'cycle', label: 'Cycle', type: 'text', required: true },
			],
		}
		const html = renderToStaticMarkup(
			createElement(ElicitationPromptView, {
				prompt,
				queueIndex: 0,
				queueTotal: 2,
				nowMs: now,
				onAnswer: () => undefined,
			}),
		)
		expect(html).toContain('linear is asking')
		expect(html).toContain('MCP form')
		expect(html).toContain('1 of 2')
		expect(html).toContain('1/2 required')
		expect(html).toContain('Expires in 1m 30s')
	})

	it('renders ConsentScopeList with scope counts and Read/Write/Admin risk badges', () => {
		const html = renderToStaticMarkup(
			createElement(ConsentScopeList, {
				requestedScopes: ['hare:read', 'hare:write', 'hare:admin'],
			}),
		)
		expect(html).toContain('data-consent-scope-list')
		expect(html).toContain('3 scopes')
		expect(html).toContain('Read-only')
		expect(html).toContain('Write access')
		expect(html).toContain('Admin access')
	})
})
