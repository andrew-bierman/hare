import { QueryClient } from '@tanstack/react-query'
import { isNotFound } from '@tanstack/react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'
import { createRecordingApiClient, type RecordingApiClient } from './recording-api'

const apiState = vi.hoisted(() => ({
	client: null as RecordingApiClient | null,
}))

vi.mock('../src/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return { ...actual, apiClient: () => Promise.resolve({ v1: apiState.client!.v1 }) }
})

import { adminOrgsQuery, adminReconcileRunsQuery } from '../src/lib/admin'
import { agentSettingsQuery } from '../src/lib/agent-settings'
import { connectedAppsQuery } from '../src/lib/connected-apps-queries'
import { membersQuery } from '../src/lib/member-queries'
import {
	dailySpendQuery,
	ledgerEntriesQuery,
	USAGE_LEDGER_PAGE_SIZE,
	usageSummaryQuery,
} from '../src/lib/usage'
import { workflowRunsQuery } from '../src/lib/workflow-runs'
import { ApiError } from '../src/lib/api-client'
import { Route as AdminRoute } from '../src/routes/_app/admin'
import { Route as ConnectedAppsRoute } from '../src/routes/_app/connected-apps'
import { Route as MembersRoute } from '../src/routes/_app/members'
import { Route as SettingsRoute } from '../src/routes/_app/settings/$agentId'
import { Route as UsageRoute } from '../src/routes/_app/usage'
import { Route as WorkflowsRoute } from '../src/routes/_app/workflows/$agentId'

let client: RecordingApiClient
let queryClient: QueryClient

beforeEach(() => {
	client = createRecordingApiClient()
	apiState.client = client
	queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
	// The loaders prefetch in the browser only.
	vi.stubGlobal('window', {})
})

afterEach(() => {
	queryClient.clear()
	vi.unstubAllGlobals()
})

async function load(
	route: { options: { loader?: unknown } },
	activeOrganizationId: string | null = 'org-1',
) {
	const { loader } = route.options
	if (typeof loader !== 'function') throw new Error('Missing loader')
	return (await loader({
		context: { queryClient, session: { session: { activeOrganizationId } } },
		params: { agentId: 'agent-1' },
	})) as unknown
}

const agent = { orgId: 'org-1', agentId: 'agent-1' }

const PAGES = [
	{ name: 'Members', route: MembersRoute, keys: [membersQuery('org-1').queryKey] },
	{
		name: 'Usage',
		route: UsageRoute,
		keys: [
			usageSummaryQuery('org-1').queryKey,
			dailySpendQuery('org-1').queryKey,
			ledgerEntriesQuery('org-1', { page: 0, pageSize: USAGE_LEDGER_PAGE_SIZE }).queryKey,
		],
	},
	{
		name: 'Admin',
		route: AdminRoute,
		keys: [adminOrgsQuery.queryKey, adminReconcileRunsQuery.queryKey],
	},
	{ name: 'Connected apps', route: ConnectedAppsRoute, keys: [connectedAppsQuery().queryKey] },
	{
		name: 'Workflows',
		route: WorkflowsRoute,
		keys: [agentSettingsQuery('org-1', 'agent-1').queryKey, workflowRunsQuery(agent).queryKey],
	},
]

const ORG_PAGES = PAGES.filter(({ route }) => route !== AdminRoute && route !== ConnectedAppsRoute)

describe('page loaders', () => {
	for (const { name, route, keys } of PAGES) {
		it(`${name} opens with its queries in the cache`, async () => {
			await load(route)
			const cached = queryClient.getQueryCache().getAll()
			expect(cached.map((query) => query.queryKey)).toEqual(keys)
			expect(cached.map((query) => query.state.status)).toEqual(keys.map(() => 'success'))
		})

		it(`${name} opens when its requests fail`, async () => {
			client.respond(() => ({ data: null, error: { value: { message: 'It broke.' } } }))
			await load(route)
			const cached = queryClient.getQueryCache().getAll()
			expect(cached.map((query) => query.state.status)).toEqual(keys.map(() => 'error'))
		})
	}

	for (const { name, route } of ORG_PAGES)
		it(`${name} asks for nothing without an organization`, async () => {
			expect(await load(route, null)).toBeNull()
			expect(client.calls).toEqual([])
		})

	it('agent settings loader throws notFound on 404 and rethrows 500 errors', async () => {
		client.respond(() => ({
			data: null,
			error: { status: 404, value: { error: 'NOT_FOUND', message: 'No such agent.' } },
		}))
		let missing: unknown
		try {
			await load(SettingsRoute)
		} catch (err) {
			missing = err
		}
		expect(isNotFound(missing)).toBe(true)

		queryClient.clear()
		client.respond(() => ({
			data: null,
			error: { status: 500, value: { error: 'INTERNAL_ERROR', message: 'Server failed.' } },
		}))
		let failure: unknown
		try {
			await load(SettingsRoute)
		} catch (err) {
			failure = err
		}
		expect(isNotFound(failure)).toBe(false)
		expect(failure).toBeInstanceOf(ApiError)
		expect(failure).toMatchObject({ status: 500, message: 'Server failed.' })
	})
})
