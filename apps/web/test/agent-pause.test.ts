import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'
import { createRecordingApiClient, type RecordingApiClient } from './recording-api'

type MutationOptions = {
	mutationFn: (paused: boolean) => Promise<{ paused: boolean }>
	onSuccess: (data: { paused: boolean }) => Promise<void>
	onError: (error: Error) => void
}

type FakeAgentsCollection = {
	has: ReturnType<typeof vi.fn<(id: string) => boolean>>
	update: ReturnType<typeof vi.fn>
}

const state = vi.hoisted(() => ({
	options: null as MutationOptions | null,
	apiClient: null as RecordingApiClient | null,
	agents: null as FakeAgentsCollection | null,
	queryClient: { invalidateQueries: vi.fn() },
	toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@tanstack/react-query', () => ({
	useMutation: (options: MutationOptions) => {
		state.options = options
		return options
	},
	useQueryClient: () => state.queryClient,
}))

vi.mock('sonner', () => ({ toast: state.toast }))

vi.mock('../src/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return { ...actual, apiClient: () => Promise.resolve({ v1: state.apiClient!.v1 }) }
})

vi.mock('../src/lib/db', () => ({
	getHareDb: () => ({
		agents: () => state.agents,
	}),
}))

import { useSetAgentPaused } from '../src/lib/agent-pause'

let client: RecordingApiClient
let updatedDraft: { status: string } | null
let settled: ReturnType<typeof vi.fn>

function installAgents(hasAgent: boolean) {
	settled = vi.fn().mockResolvedValue(undefined)
	const update = vi.fn(
		(_id: string, _options: { optimistic: boolean }, fn: (draft: { status: string }) => void) => {
			updatedDraft = { status: 'active' }
			fn(updatedDraft)
			return { when: settled }
		},
	)
	state.agents = {
		has: vi.fn(() => hasAgent),
		update,
	}
}

function options() {
	if (!state.options) throw new Error('Mutation was not configured')
	return state.options
}

beforeEach(() => {
	client = createRecordingApiClient()
	state.apiClient = client
	state.options = null
	state.toast.success.mockReset()
	state.toast.error.mockReset()
	state.queryClient.invalidateQueries.mockReset()
	updatedDraft = null
})

describe('useSetAgentPaused', () => {
	it('pauses optimistically through TanStack DB and waits for settlement', async () => {
		installAgents(true)
		useSetAgentPaused({ orgId: 'org-1', agentId: 'agent-1' })

		await expect(options().mutationFn(true)).resolves.toEqual({ paused: true })
		expect(state.agents?.has).toHaveBeenCalledWith('agent-1')
		expect(state.agents?.update).toHaveBeenCalledWith(
			'agent-1',
			{ optimistic: true },
			expect.any(Function),
		)
		expect(updatedDraft).toEqual({ status: 'suspended' })
		expect(settled).toHaveBeenCalledWith('settled')
		expect(client.calls).toHaveLength(0)
	})

	it('resumes without optimistic update so the server has settled before chat reconnects', async () => {
		installAgents(true)
		useSetAgentPaused({ orgId: 'org-1', agentId: 'agent-1' })

		await expect(options().mutationFn(false)).resolves.toEqual({ paused: false })
		expect(state.agents?.update).toHaveBeenCalledWith(
			'agent-1',
			{ optimistic: false },
			expect.any(Function),
		)
		expect(updatedDraft).toEqual({ status: 'active' })
		expect(settled).toHaveBeenCalledWith('settled')
	})

	it('falls back to the Eden endpoint when the agent is not in the local collection', async () => {
		installAgents(false)
		client.respond(() => ({ data: { paused: true }, error: null, status: 200 }))
		useSetAgentPaused({ orgId: 'org-1', agentId: 'agent-1' })

		await expect(options().mutationFn(true)).resolves.toEqual({ paused: true })
		expect(client.calls.at(-1)).toEqual({
			path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'paused'],
			method: 'put',
			arg: { paused: true },
		})
		expect(state.agents?.update).not.toHaveBeenCalled()
	})

	it('surfaces server errors from the fallback endpoint', async () => {
		installAgents(false)
		client.respond(() => ({
			data: null,
			error: { value: { message: 'Only owners can pause agents.' } },
		}))
		useSetAgentPaused({ orgId: 'org-1', agentId: 'agent-1' })

		await expect(options().mutationFn(false)).rejects.toThrow('Only owners can pause agents.')
	})

	it('announces success and invalidates the org agent queries', async () => {
		useSetAgentPaused({ orgId: 'org-1', agentId: 'agent-1' })

		await options().onSuccess({ paused: true })
		expect(state.toast.success).toHaveBeenCalledWith('Agent paused')
		expect(state.queryClient.invalidateQueries).toHaveBeenCalledWith({
			queryKey: ['agents', 'org-1'],
		})

		await options().onSuccess({ paused: false })
		expect(state.toast.success).toHaveBeenCalledWith('Agent resumed')
	})

	it('shows the failure message in a toast', () => {
		useSetAgentPaused({ orgId: 'org-1', agentId: 'agent-1' })
		options().onError(new Error('Agent is busy.'))
		expect(state.toast.error).toHaveBeenCalledWith('Agent is busy.')
	})
})
