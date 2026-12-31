import { vi } from 'vitest'
import type * as HareChat from '@/lib/hare-chat'
import { fixtures } from './fixtures/runs'
import { overflowSuite } from './suite'

// The chat's socket cannot open here, so the components get a stub agent instead.
vi.mock('@/lib/hare-chat', async (importOriginal) => {
	const { hare } = await import('./fixtures/fake-hare')
	return {
		...(await importOriginal<typeof HareChat>()),
		useHareAgent: () => hare,
		HareAgentProvider: ({ children }: { children: React.ReactNode }) => children,
	}
})

overflowSuite(fixtures)
