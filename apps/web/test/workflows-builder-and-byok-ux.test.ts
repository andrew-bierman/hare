import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { ByokKeysCardView } from '../src/components/byok-keys'
import type { OrgProviderKeyMetadata } from '../src/lib/byok'
import { initialByokKeyForm } from '../src/lib/byok-key-form'
import type { Workflow } from '../src/lib/workflow-edit'
import {
	duplicateWorkflowDraft,
	filterByokKeys,
	summarizeByokKeys,
	summarizeWorkflowPipeline,
	summarizeWorkflowsFleet,
} from '../src/lib/workflows-builder-ux'

const makeWorkflow = (overrides: Partial<Workflow> = {}): Workflow => ({
	name: 'daily-brief',
	description: '',
	maxConcurrency: 3,
	triggers: { webhook: false },
	steps: [
		{
			id: 'draft',
			type: 'agent',
			needs: [],
			join: 'all',
			prompt: 'Draft report',
			retries: 2,
			timeoutMinutes: 10,
			onError: 'fail',
		},
		{
			id: 'approve',
			type: 'approval',
			needs: ['draft'],
			join: 'all',
			message: 'Approve?',
			timeoutHours: 24,
		},
		{
			id: 'send',
			type: 'agent',
			needs: ['approve'],
			join: 'all',
			prompt: 'Send it',
			retries: 2,
			timeoutMinutes: 10,
			onError: 'fail',
		},
	],
	...overrides,
})

const makeKey = (overrides: Partial<OrgProviderKeyMetadata> = {}): OrgProviderKeyMetadata => ({
	id: 'k1',
	organizationId: 'org1',
	provider: 'anthropic',
	last4: '1234',
	gatewayId: null,
	baseUrl: null,
	status: 'active',
	verifiedAt: '2026-12-23T00:00:00.000Z',
	rotatedAt: null,
	createdBy: null,
	createdAt: '2026-12-23T00:00:00.000Z',
	updatedAt: '2026-12-23T00:00:00.000Z',
	...overrides,
})

describe('workflow builder summary, pipeline preview, and duplication', () => {
	it('summarizes fleet capacity, total steps, webhooks, and approval-gated workflows', () => {
		const w1 = makeWorkflow({ name: 'triage', triggers: { webhook: true } })
		const w2 = makeWorkflow({
			name: 'digest',
			steps: [
				{
					id: 'wait',
					type: 'sleep',
					needs: [],
					join: 'all',
					minutes: 15,
				},
			],
		})
		expect(summarizeWorkflowsFleet([w1, w2])).toEqual({
			total: 2,
			max: 10,
			totalSteps: 4,
			webhookCount: 1,
			approvalWorkflowCount: 1,
		})
	})

	it('summarizes step pipeline preview with truncation count and type counts', () => {
		const wf = makeWorkflow()
		expect(summarizeWorkflowPipeline(wf, 2)).toEqual({
			visibleSteps: [
				{ id: 'draft', type: 'agent' },
				{ id: 'approve', type: 'approval' },
			],
			hiddenCount: 1,
			agentSteps: 2,
			approvalSteps: 1,
			sleepSteps: 0,
		})
	})

	it('duplicates a workflow with unique slug and clears webhook trigger to prevent conflict', () => {
		const source = makeWorkflow({ name: 'daily-brief', triggers: { webhook: true } })
		const firstCopy = duplicateWorkflowDraft(source, [source])
		expect(firstCopy.name).toBe('daily-brief-copy')
		expect(firstCopy.triggers.webhook).toBe(false)
		expect(firstCopy.steps).toEqual(source.steps)
		expect(firstCopy.steps[0]).not.toBe(source.steps[0])

		const secondCopy = duplicateWorkflowDraft(source, [source, firstCopy])
		expect(secondCopy.name).toBe('daily-brief-copy-2')
	})
})

describe('BYOK keys summary, filtering, and locked pending state', () => {
	const keys = [
		makeKey({ id: 'k1', provider: 'anthropic', verifiedAt: '2026-12-23T00:00:00.000Z' }),
		makeKey({ id: 'k2', provider: 'openai', verifiedAt: null }),
		makeKey({
			id: 'k3',
			provider: 'cfgateway',
			gatewayId: 'prod-gw',
			baseUrl: 'https://gateway.ai.cloudflare.com/v1/acc/prod-gw/compat',
			verifiedAt: '2026-12-24T00:00:00.000Z',
		}),
	]

	it('summarizes and filters saved BYOK keys by status, gateway, and query', () => {
		expect(summarizeByokKeys(keys)).toEqual({
			total: 3,
			verified: 2,
			unverified: 1,
			gateway: 1,
		})
		expect(filterByokKeys(keys, { filter: 'verified', query: '' }).map((k) => k.provider)).toEqual([
			'anthropic',
			'cfgateway',
		])
		expect(
			filterByokKeys(keys, { filter: 'unverified', query: '' }).map((k) => k.provider),
		).toEqual(['openai'])
		expect(
			filterByokKeys(keys, { filter: 'gateway', query: 'prod-gw' }).map((k) => k.provider),
		).toEqual(['cfgateway'])
	})

	it('renders health summary and locks every button including filters while pending', () => {
		const html = renderToStaticMarkup(
			createElement(ByokKeysCardView, {
				keys,
				form: initialByokKeyForm(),
				pending: { action: 'test', provider: 'anthropic' },
			}),
		)
		expect(html).toContain('data-byok-keys-summary')
		expect(html).toContain('3 keys')
		expect(html).toContain('2 verified')
		expect(html).toContain('1 gateway / custom URL')
		const renderedButtons = html.match(/<button.*?<\/button>/g) ?? []
		expect(renderedButtons.length).toBeGreaterThan(0)
		expect(renderedButtons.every((button) => / disabled=""/.test(button))).toBe(true)
	})
})
