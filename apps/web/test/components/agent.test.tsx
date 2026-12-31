import { vi } from 'vitest'
import { fixtures } from './fixtures/agent'
import { overflowSuite } from './suite'

vi.mock('agents/react', async () => (await import('./fixtures/fakes')).agentsReact)
vi.mock('agents/voice/react', async () => (await import('./fixtures/fakes')).voiceReact)
vi.mock('@cloudflare/think/react', async () => (await import('./fixtures/fakes')).thinkReact)
vi.mock('@tanstack/react-router', async (original) => ({
	...(await original<object>()),
	useRouteContext: (await import('./fixtures/fakes')).routeContext,
}))

overflowSuite(fixtures)
