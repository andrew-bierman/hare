import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { getHareDb, useAgentsLive } from '../src/lib/db'

interface ProbeAgent {
	id: string
	name: string
}

const serverAgents = [
	{
		id: 'zzz',
		name: 'Newest',
		templateId: 'assistant',
		status: 'active',
		createdAt: '2026-01-02T00:00:00.000Z',
		modelId: null,
		timezone: 'UTC',
	},
	{
		id: 'aaa',
		name: 'Oldest',
		templateId: 'assistant',
		status: 'active',
		createdAt: '2026-01-01T00:00:00.000Z',
		modelId: null,
		timezone: 'UTC',
	},
]

function Probe({ orgId, fallback }: { orgId: string; fallback: readonly ProbeAgent[] }) {
	const live = useAgentsLive(orgId)
	const agents = (live.data ?? fallback) as readonly ProbeAgent[]
	return createElement('pre', null, agents.map((agent) => agent.name).join(','))
}

function makeQueryClient() {
	const queryClient = new QueryClient({
		defaultOptions: { queries: { staleTime: Infinity } },
	})
	queryClient.setQueryData(['agents', 'org-1'], { role: 'owner', agents: serverAgents })
	return queryClient
}

describe('useAgentsLive', () => {
	it('falls back to the loader cache before the live collection is ready on the server', () => {
		const queryClient = makeQueryClient()
		const html = renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client: queryClient },
				createElement(Probe, { orgId: 'org-1', fallback: serverAgents }),
			),
		)
		expect(html).toBe('<pre>Newest,Oldest</pre>')
	})

	it('keeps the newest-first order once the live collection is ready', async () => {
		const queryClient = makeQueryClient()
		const collection = getHareDb(queryClient).agents('org-1')
		collection.startSyncImmediate()
		await collection.preload()

		const html = renderToStaticMarkup(
			createElement(
				QueryClientProvider,
				{ client: queryClient },
				createElement(Probe, { orgId: 'org-1', fallback: [] }),
			),
		)
		expect(html).toBe('<pre>Newest,Oldest</pre>')
	})
})
