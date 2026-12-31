import { describe, expect, it } from 'vitest'
import {
	buildWebhookCurlSnippet,
	countSkillsByAuthor,
	type FilterableSkill,
	filterSkills,
	skillBodyStats,
} from '../src/lib/skills-webhooks-ux'

const sampleSkills: FilterableSkill[] = [
	{
		slug: 'weekly-status',
		command: '/weekly-status',
		title: 'Weekly Status',
		description: 'Draft a concise status update.',
		body: '1. Shipped\n2. Blockers\n3. Next',
		authoredBy: 'user',
	},
	{
		slug: 'triage-bug',
		command: '/triage-bug',
		title: 'Bug Triage',
		description: 'Reproduce and summarize stack traces.',
		body: 'Collect logs and check regressions.',
		authoredBy: 'agent',
	},
	{
		slug: 'release-notes',
		command: '/release-notes',
		title: 'Release Notes',
		description: 'Group merged PRs by theme.',
		body: 'Scan git log.',
		authoredBy: 'agent',
	},
]

describe('AgentSkills filter and stats helpers', () => {
	it('counts skills by author in a single pass', () => {
		expect(countSkillsByAuthor(sampleSkills)).toEqual({ all: 3, agent: 2, user: 1 })
		expect(countSkillsByAuthor([])).toEqual({ all: 0, agent: 0, user: 0 })
	})

	it('filters skills by author and query across slug, title, description, and body', () => {
		expect(filterSkills(sampleSkills, { query: '', author: 'agent' }).map((s) => s.slug)).toEqual([
			'triage-bug',
			'release-notes',
		])
		expect(filterSkills(sampleSkills, { query: 'stack traces', author: 'all' })).toHaveLength(1)
		expect(filterSkills(sampleSkills, { query: 'git log', author: 'agent' })[0]?.slug).toBe(
			'release-notes',
		)
		expect(filterSkills(sampleSkills, { query: '/weekly', author: 'user' })[0]?.slug).toBe(
			'weekly-status',
		)
		expect(filterSkills(sampleSkills, { query: '/weekly', author: 'agent' })).toEqual([])
	})

	it('computes line and character counts for skill instructions', () => {
		expect(skillBodyStats('')).toEqual({ lines: 0, chars: 0 })
		expect(skillBodyStats('single line')).toEqual({ lines: 1, chars: 11 })
		expect(skillBodyStats('a\nb\nc')).toEqual({ lines: 3, chars: 5 })
	})
})

describe('buildWebhookCurlSnippet', () => {
	it('uses a placeholder secret by default and includes Standard Webhooks signing headers', () => {
		const snippet = buildWebhookCurlSnippet({
			url: 'https://hare.example.com/webhooks/ag_123',
			payload: JSON.stringify({ event: 'agent.ping', message: 'Hello from webhook test' }),
		})
		expect(snippet).toContain("SECRET='whsec_YOUR_WEBHOOK_SECRET'")
		expect(snippet).toContain('webhook-id: $ID')
		expect(snippet).toContain('webhook-timestamp: $TS')
		expect(snippet).toContain('webhook-signature: v1,$SIG')
		expect(snippet).toContain('agent.ping')
		expect(snippet).toContain("curl -X POST 'https://hare.example.com/webhooks/ag_123'")
	})

	it('substitutes a freshly revealed secret, includes the payload, and shell-escapes quotes', () => {
		const snippet = buildWebhookCurlSnippet({
			url: "https://hare.example.com/webhooks/a'b",
			secret: 'whsec_test_123',
			payload: JSON.stringify({ event: 'workflow.deploy-check.test', message: "hi 'there'" }),
		})
		expect(snippet).toContain("SECRET='whsec_test_123'")
		expect(snippet).toContain('workflow.deploy-check.test')
		expect(snippet).toContain("https://hare.example.com/webhooks/a'\\''b")
	})
})
