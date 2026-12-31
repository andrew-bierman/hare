import { QueryClient, QueryObserver } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'
import { createRecordingApiClient, type RecordingApiClient } from './recording-api'

const apiState = vi.hoisted(() => ({
	client: null as RecordingApiClient | null,
}))

vi.mock('../src/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return { ...actual, apiClient: () => Promise.resolve({ v1: apiState.client!.v1 }) }
})

import { activityQuery, DELIVERY_LABELS, STATUS_LABELS, TRIGGER_LABELS } from '../src/lib/activity'
import { connectedAppsQuery, revokeConnectedAppRequest } from '../src/lib/connected-apps-queries'
import {
	adminOrgsQuery,
	adminReconcileRunsQuery,
	getIsPlatformAdmin,
	grantOrgCreditsRequest,
	isPlatformAdminQuery,
	setOrgCapsRequest,
	setOrgSuspendedRequest,
	setOrgVoiceRequest,
} from '../src/lib/admin'
import { agentsQuery, createAgentRequest, newAgentOptionsQuery } from '../src/lib/agent-queries'
import {
	agentSkillsQuery,
	agentSkillsQueryKey,
	archiveAgentSkillRequest,
	saveAgentSkillRequest,
} from '../src/lib/agent-skills'
import {
	agentWebhookQuery,
	createOrRotateWebhook,
	deleteWebhook,
	setWebhookEnabled,
} from '../src/lib/agent-webhooks'
import { ApiError, isNotFoundError, unwrap } from '../src/lib/api-client'
import {
	addOrgProviderKey,
	checkProviderConnection,
	deleteOrgProviderKey,
	orgProviderKeysQuery,
	orgProviderKeysQueryKey,
	orgProviderModelsQuery,
	rotateOrgProviderKey,
	testOrgProviderKey,
} from '../src/lib/byok'
import { getLandingData } from '../src/lib/landing'
import {
	dailySpendQuery,
	ledgerEntriesQuery,
	saveOrgTimezoneRequest,
	usageSummaryQuery,
} from '../src/lib/usage'

let client: RecordingApiClient

beforeEach(() => {
	client = createRecordingApiClient()
	apiState.client = client
})

type QueryFn = (context: unknown) => Promise<unknown>
async function runQuery(options: { queryFn?: unknown }) {
	const fn = options.queryFn
	if (typeof fn !== 'function') throw new Error('Missing queryFn')
	return (fn as QueryFn)({})
}

describe('unwrap', () => {
	it('surfaces the server message, an Error message, or a generic failure', () => {
		expect(() => unwrap({ data: null, error: { value: { message: 'Nope' } } })).toThrow('Nope')
		expect(() => unwrap({ data: null, error: new Error('Boom') })).toThrow('Boom')
		expect(() => unwrap({ data: null, error: { status: 500 } })).toThrow('Request failed.')
		expect(unwrap({ data: { ok: true }, error: null })).toEqual({ ok: true })
	})

	it('preserves HTTP status and error code on ApiError', () => {
		let caught: unknown
		try {
			unwrap({
				data: null,
				error: { status: 404, value: { error: 'NOT_FOUND', message: 'Missing agent.' } },
			})
		} catch (err) {
			caught = err
		}
		expect(caught).toBeInstanceOf(ApiError)
		expect(caught).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'Missing agent.' })
		expect(isNotFoundError(caught)).toBe(true)
		expect(isNotFoundError(new ApiError('Boom', { status: 500 }))).toBe(false)
		expect(isNotFoundError(new Error('Plain error'))).toBe(false)
	})
})

describe('activity query', () => {
	it('loads the organization activity for a day range and polls faster while live', async () => {
		const query = activityQuery('org-1', 7)
		expect(query.queryKey).toEqual(['activity', 'org-1', 7])
		expect(query.enabled).toBe(true)
		expect(activityQuery('', 30).enabled).toBe(false)

		const interval = query.refetchInterval
		if (typeof interval !== 'function') throw new Error('Missing refetchInterval')
		const intervalFn = interval as unknown as (input: {
			state: { data?: { live: unknown[] } }
		}) => number
		expect(intervalFn({ state: { data: { live: [{}] } } })).toBe(5_000)
		expect(intervalFn({ state: { data: { live: [] } } })).toBe(30_000)
		expect(intervalFn({ state: {} })).toBe(30_000)

		const activity = { live: [], totals: {} }
		client.respond(() => ({ data: activity, error: null, status: 200 }))
		expect(await runQuery(query)).toEqual(activity)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'activity'],
			method: 'get',
			arg: { query: { days: 7 } },
		})
	})

	it('labels every trigger, run status, and webhook delivery result', () => {
		expect(TRIGGER_LABELS).toEqual({
			chat: 'Chat',
			voice: 'Voice call',
			api: 'API',
			schedule: 'Schedule',
			webhook: 'Webhook',
			sub_agent: 'Sub-agent',
		})
		expect(STATUS_LABELS).toEqual({
			running: 'Running',
			completed: 'Completed',
			error: 'Failed',
			aborted: 'Stopped',
			interrupted: 'Interrupted',
		})
		expect(DELIVERY_LABELS).toEqual({
			accepted: 'Last delivery accepted',
			duplicate: 'Last delivery was a duplicate',
			rejected: 'Last delivery rejected',
		})
	})
})

describe('agent queries and requests', () => {
	it('loads agents and new-agent options with the org in the key', async () => {
		const agents = agentsQuery('org-1')
		expect(agents.queryKey).toEqual(['agents', 'org-1'])
		expect(agents.enabled).toBe(true)
		expect(agentsQuery('').enabled).toBe(false)

		const list = { role: 'owner', agents: [{ id: 'agent-1' }] }
		client.respond(() => ({ data: list, error: null, status: 200 }))
		expect(await runQuery(agents)).toEqual(list)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents'],
			method: 'get',
			arg: undefined,
		})

		const options = newAgentOptionsQuery('org-1')
		expect(options.queryKey).toEqual(['agents', 'org-1', 'new-options'])
		expect(options.enabled).toBe(true)
		expect(options.staleTime).toBe(5 * 60_000)
		expect(newAgentOptionsQuery('').enabled).toBe(false)

		const newOptions = { templates: [{ id: 'assistant' }], models: [] }
		client.respond(() => ({ data: newOptions, error: null, status: 200 }))
		expect(await runQuery(options)).toEqual(newOptions)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', 'options'],
			method: 'get',
			arg: undefined,
		})
	})

	it('creates an agent with its input and surfaces server errors', async () => {
		const input = {
			name: 'Helper',
			templateId: 'assistant',
			modelId: 'openai/gpt-5',
			timezone: 'UTC',
		}
		client.respond(() => ({ data: { id: 'agent-1' }, error: null, status: 200 }))
		expect(await createAgentRequest('org-1', input)).toEqual({ id: 'agent-1' })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents'],
			method: 'post',
			arg: input,
		})

		client.respond(() => ({
			data: null,
			error: { status: 402, value: { message: 'Add credits first.' } },
		}))
		await expect(createAgentRequest('org-1', input)).rejects.toThrow('Add credits first.')
	})
})

describe('agent skills queries and requests', () => {
	it('scopes skill keys by status and only queries with both ids', async () => {
		expect(agentSkillsQueryKey('org-1', 'agent-1')).toEqual([
			'agents',
			'org-1',
			'agent-1',
			'skills',
			'active',
		])
		expect(agentSkillsQueryKey('org-1', 'agent-1', 'all')).toEqual([
			'agents',
			'org-1',
			'agent-1',
			'skills',
			'all',
		])

		const all = agentSkillsQuery('org-1', 'agent-1', 'all')
		expect(all.queryKey).toEqual(['agents', 'org-1', 'agent-1', 'skills', 'all'])
		expect(all.enabled).toBe(true)
		expect(all.staleTime).toBe(30_000)
		expect(agentSkillsQuery('org-1', '').enabled).toBe(false)
		expect(agentSkillsQuery('', 'agent-1').enabled).toBe(false)

		const skills = { skills: [{ slug: 'triage', status: 'archived' }] }
		client.respond(() => ({ data: skills, error: null, status: 200 }))
		expect(await runQuery(all)).toEqual(skills)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'skills'],
			method: 'get',
			arg: { query: { status: 'all' } },
		})
	})

	it('saves and archives a skill, propagating failures', async () => {
		const body = {
			title: 'Triage',
			description: 'Routes bugs',
			body: '# Triage',
		}
		client.respond(() => ({ data: { slug: 'triage' }, error: null, status: 200 }))
		expect(
			await saveAgentSkillRequest({ orgId: 'org-1', agentId: 'agent-1', slug: 'triage', body }),
		).toEqual({ slug: 'triage' })
		expect(client.calls.at(-1)).toEqual({
			path: [
				'v1',
				'orgs',
				{ orgId: 'org-1' },
				'agents',
				{ agentId: 'agent-1' },
				'skills',
				{ slug: 'triage' },
			],
			method: 'put',
			arg: body,
		})

		client.respond(() => ({ data: { archived: true }, error: null, status: 200 }))
		expect(
			await archiveAgentSkillRequest({ orgId: 'org-1', agentId: 'agent-1', slug: 'triage' }),
		).toEqual({ archived: true })
		expect(client.calls.at(-1)).toEqual({
			path: [
				'v1',
				'orgs',
				{ orgId: 'org-1' },
				'agents',
				{ agentId: 'agent-1' },
				'skills',
				{ slug: 'triage' },
			],
			method: 'delete',
			arg: undefined,
		})

		client.respond(() => ({ data: null, error: { value: { message: 'Skill is built in.' } } }))
		await expect(
			archiveAgentSkillRequest({ orgId: 'org-1', agentId: 'agent-1', slug: 'triage' }),
		).rejects.toThrow('Skill is built in.')
	})
})

describe('agent webhook queries and requests', () => {
	it('reads, creates, toggles, and deletes the webhook', async () => {
		const query = agentWebhookQuery('org-1', 'agent-1')
		expect(query.queryKey).toEqual(['agents', 'org-1', 'agent-1', 'webhook'])
		expect(query.enabled).toBe(true)
		expect(agentWebhookQuery('org-1', '').enabled).toBe(false)

		const webhook = { url: 'https://hare.test/hooks/1', enabled: true }
		client.respond(() => ({ data: webhook, error: null, status: 200 }))
		expect(await runQuery(query)).toEqual(webhook)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'webhook'],
			method: 'get',
			arg: undefined,
		})

		await createOrRotateWebhook('org-1', 'agent-1')
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'webhook'],
			method: 'post',
			arg: undefined,
		})

		await setWebhookEnabled('org-1', 'agent-1', false)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'webhook'],
			method: 'patch',
			arg: { enabled: false },
		})

		await deleteWebhook('org-1', 'agent-1')
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'webhook'],
			method: 'delete',
			arg: undefined,
		})
	})
})

describe('admin queries and requests', () => {
	it('reads platform-admin status, orgs, and reconcile runs', async () => {
		expect(isPlatformAdminQuery.queryKey).toEqual(['admin', 'me'])
		expect(isPlatformAdminQuery.staleTime).toBe(5 * 60_000)
		client.respond(() => ({ data: { isPlatformAdmin: true }, error: null, status: 200 }))
		expect(await getIsPlatformAdmin()).toBe(true)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'me'],
			method: 'get',
			arg: undefined,
		})

		const orgs = { orgs: [{ id: 'org-1' }] }
		client.respond(() => ({ data: orgs, error: null, status: 200 }))
		expect(await runQuery(adminOrgsQuery)).toEqual(orgs)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'orgs'],
			method: 'get',
			arg: undefined,
		})

		const runs = { runs: [{ id: 'reconcile-1' }] }
		client.respond(() => ({ data: runs, error: null, status: 200 }))
		expect(await runQuery(adminReconcileRunsQuery)).toEqual(runs)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'reconcile-runs'],
			method: 'get',
			arg: undefined,
		})
	})

	it('sends each org admin mutation to its own endpoint', async () => {
		client.respond(() => ({ data: { ok: true }, error: null, status: 200 }))

		await grantOrgCreditsRequest('org-1', { amountUsd: '5', ref: 'grant:goodwill-1' })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'orgs', { orgId: 'org-1' }, 'grant'],
			method: 'post',
			arg: { amountUsd: '5', ref: 'grant:goodwill-1' },
		})

		await setOrgCapsRequest('org-1', { dailyCapUsd: '5', markupBps: 12_500 })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'orgs', { orgId: 'org-1' }, 'caps'],
			method: 'patch',
			arg: { dailyCapUsd: '5', markupBps: 12_500 },
		})

		await setOrgSuspendedRequest('org-1', { suspended: true })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'orgs', { orgId: 'org-1' }, 'status'],
			method: 'patch',
			arg: { suspended: true },
		})

		await setOrgVoiceRequest('org-1', { enabled: false })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'admin', 'orgs', { orgId: 'org-1' }, 'voice'],
			method: 'patch',
			arg: { enabled: false },
		})
	})
})

describe('connected apps and landing', () => {
	it('lists and revokes connected apps', async () => {
		expect(connectedAppsQuery().queryKey).toEqual(['connected-apps'])
		const apps = { consents: [{ id: 'consent-1' }] }
		client.respond(() => ({ data: apps, error: null, status: 200 }))
		expect(await runQuery(connectedAppsQuery())).toEqual(apps)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'me', 'connected-apps'],
			method: 'get',
			arg: undefined,
		})

		await revokeConnectedAppRequest('consent-1')
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'me', 'connected-apps', { consentId: 'consent-1' }],
			method: 'delete',
			arg: undefined,
		})
	})

	it('loads public landing data', async () => {
		const landing = { pricing: [] }
		client.respond(() => ({ data: landing, error: null, status: 200 }))
		expect(await getLandingData()).toEqual(landing)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'landing'],
			method: 'get',
			arg: undefined,
		})
	})
})

describe('BYOK queries and requests', () => {
	it('loads saved keys and provider models with cache settings', async () => {
		expect(orgProviderKeysQueryKey('org-1')).toEqual(['org-provider-keys', 'org-1'])
		const keys = orgProviderKeysQuery('org-1')
		expect(keys.queryKey).toEqual(['org-provider-keys', 'org-1'])
		expect(keys.enabled).toBe(true)
		expect(orgProviderKeysQuery('').enabled).toBe(false)

		const keyList = [{ provider: 'anthropic', last4: '1234' }]
		client.respond(() => ({ data: keyList, error: null, status: 200 }))
		expect(await runQuery(keys)).toEqual(keyList)
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'provider-keys'],
			method: 'get',
			arg: undefined,
		})

		const models = orgProviderModelsQuery('org-1', 'anthropic')
		expect(models.queryKey).toEqual(['org-provider-keys', 'org-1', 'anthropic', 'models'])
		expect(models.staleTime).toBe(10 * 60_000)
		expect(models.retry).toBe(false)
		client.respond(() => ({ data: { models: ['claude-sonnet-4'] }, error: null, status: 200 }))
		expect(await runQuery(models)).toEqual({ models: ['claude-sonnet-4'] })
		expect(client.calls.at(-1)).toEqual({
			path: [
				'v1',
				'orgs',
				{ orgId: 'org-1' },
				'provider-keys',
				{ provider: 'anthropic' },
				'models',
			],
			method: 'get',
			arg: undefined,
		})
	})

	it('adds, rotates, checks, tests, and deletes a provider key without sending provider in the body', async () => {
		const input = {
			provider: 'anthropic',
			apiKey: 'sk-ant-1234',
			gatewayToken: null,
			gatewayId: null,
			baseUrl: null,
		}
		const body = {
			apiKey: 'sk-ant-1234',
			gatewayToken: null,
			gatewayId: null,
			baseUrl: null,
		}
		const targetPath = [
			'v1',
			'orgs',
			{ orgId: 'org-1' },
			'provider-keys',
			{ provider: 'anthropic' },
		]

		await addOrgProviderKey('org-1', input)
		expect(client.calls.at(-1)).toEqual({ path: targetPath, method: 'put', arg: body })

		await rotateOrgProviderKey('org-1', input)
		expect(client.calls.at(-1)).toEqual({
			path: [...targetPath, 'rotate'],
			method: 'post',
			arg: body,
		})

		await checkProviderConnection('org-1', input)
		expect(client.calls.at(-1)).toEqual({
			path: [...targetPath, 'check'],
			method: 'post',
			arg: body,
		})

		await testOrgProviderKey('org-1', 'anthropic')
		expect(client.calls.at(-1)).toEqual({
			path: [...targetPath, 'test'],
			method: 'post',
			arg: undefined,
		})

		await deleteOrgProviderKey('org-1', 'anthropic')
		expect(client.calls.at(-1)).toEqual({
			path: targetPath,
			method: 'delete',
			arg: undefined,
		})
	})
})

describe('usage queries and timezone request', () => {
	it('builds usage keys and omits the detected timezone during SSR', async () => {
		const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
		try {
			Reflect.deleteProperty(globalThis, 'window')
			const summary = usageSummaryQuery('org-1')
			expect(summary.queryKey).toEqual(['usage', 'org-1', 'summary'])
			expect(summary.enabled).toBe(true)
			expect(usageSummaryQuery('').enabled).toBe(false)
			client.respond(() => ({ data: { timezone: 'UTC' }, error: null, status: 200 }))
			expect(await runQuery(summary)).toEqual({ timezone: 'UTC' })
			expect(client.calls.at(-1)).toEqual({
				path: ['v1', 'orgs', { orgId: 'org-1' }, 'usage'],
				method: 'get',
				arg: { query: {} },
			})
		} finally {
			if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
		}

		const daily = dailySpendQuery('org-1')
		expect(daily.queryKey).toEqual(['usage', 'org-1', 'daily-spend'])
		client.respond(() => ({ data: { days: [] }, error: null, status: 200 }))
		expect(await runQuery(daily)).toEqual({ days: [] })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'usage', 'daily'],
			method: 'get',
			arg: { query: {} },
		})

		const ledger = ledgerEntriesQuery('org-1', { page: 2, pageSize: 25 })
		expect(ledger.queryKey).toEqual(['usage', 'org-1', 'ledger', 2, 25])
		client.respond(() => ({ data: { entries: [], total: 0 }, error: null, status: 200 }))
		expect(await runQuery(ledger)).toEqual({ entries: [], total: 0 })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'usage', 'ledger'],
			method: 'get',
			arg: { query: { page: 2, pageSize: 25 } },
		})
	})

	it('keeps the ledger rows while paging, but not across organizations', () => {
		const queryClient = new QueryClient()
		const firstPage = ledgerEntriesQuery('org-1', { page: 0, pageSize: 25 })
		const rows = { items: [], total: 30 }
		queryClient.setQueryData<unknown>(firstPage.queryKey, rows)
		// Never subscribed, so it reports the cache without fetching.
		const observer = new QueryObserver(queryClient, firstPage)
		expect(observer.getCurrentResult()).toMatchObject({ data: rows, isPlaceholderData: false })

		observer.setOptions(ledgerEntriesQuery('org-1', { page: 1, pageSize: 25 }))
		expect(observer.getCurrentResult()).toMatchObject({
			data: rows,
			isPending: false,
			isError: false,
			isPlaceholderData: true,
		})

		observer.setOptions(ledgerEntriesQuery('org-2', { page: 1, pageSize: 25 }))
		expect(observer.getCurrentResult()).toMatchObject({ data: undefined, isPending: true })
	})

	it('saves an explicit org timezone', async () => {
		client.respond(() => ({ data: { timezone: 'America/New_York' }, error: null, status: 200 }))
		expect(await saveOrgTimezoneRequest('org-1', { timezone: 'America/New_York' })).toEqual({
			timezone: 'America/New_York',
		})
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'usage', 'timezone'],
			method: 'patch',
			arg: { timezone: 'America/New_York' },
		})
	})
})
