import type * as RouterModule from '@tanstack/react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ApiClientModule from '../src/lib/api-client'
import { createRecordingApiClient, type RecordingApiClient } from './recording-api'

type MutationOptions = {
	mutationFn: () => Promise<{ id: string }>
	onSuccess: (data: { id: string }) => Promise<void>
	onError: (error: Error) => void
}

const state = vi.hoisted(() => ({
	options: null as MutationOptions | null,
	apiClient: null as RecordingApiClient | null,
	queryClient: { invalidateQueries: vi.fn() },
	navigate: vi.fn(),
	toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@tanstack/react-query', () => ({
	useMutation: (options: MutationOptions) => {
		state.options = options
		return options
	},
	useQueryClient: () => state.queryClient,
}))

// Partial: the real api-client loads react-start, which re-exports from the router.
vi.mock('@tanstack/react-router', async (importOriginal) => {
	const actual = await importOriginal<typeof RouterModule>()
	return { ...actual, useNavigate: () => state.navigate }
})

vi.mock('sonner', () => ({ toast: state.toast }))

vi.mock('../src/lib/api-client', async (importOriginal) => {
	const actual = await importOriginal<typeof ApiClientModule>()
	return { ...actual, apiClient: () => Promise.resolve({ v1: state.apiClient!.v1 }) }
})

import { useDuplicateAgent } from '../src/lib/agent-duplicate'

let client: RecordingApiClient

function useOptions() {
	useDuplicateAgent({ orgId: 'org-1', agentId: 'agent-1' })
	if (!state.options) throw new Error('Mutation was not configured')
	return state.options
}

beforeEach(() => {
	client = createRecordingApiClient()
	state.apiClient = client
	state.options = null
	state.queryClient.invalidateQueries.mockReset()
	state.navigate.mockReset()
	state.toast.success.mockReset()
	state.toast.error.mockReset()
})

describe('useDuplicateAgent', () => {
	it('posts to the duplicate endpoint and returns the new id', async () => {
		client.respond(() => ({ data: { id: 'agent-2' }, error: null, status: 200 }))

		await expect(useOptions().mutationFn()).resolves.toEqual({ id: 'agent-2' })
		expect(client.calls).toEqual([
			{
				path: ['v1', 'orgs', { orgId: 'org-1' }, 'agents', { agentId: 'agent-1' }, 'duplicate'],
				method: 'post',
				arg: {},
			},
		])
	})

	it('surfaces server errors', async () => {
		client.respond(() => ({
			data: null,
			error: { value: { message: 'Your role cannot do this.' } },
		}))
		await expect(useOptions().mutationFn()).rejects.toThrow('Your role cannot do this.')
	})

	it('refreshes the agent list, then opens the copy', async () => {
		await useOptions().onSuccess({ id: 'agent-2' })

		expect(state.queryClient.invalidateQueries).toHaveBeenCalledWith({
			queryKey: ['agents', 'org-1'],
		})
		expect(state.toast.success).toHaveBeenCalledWith('Agent duplicated')
		expect(state.navigate).toHaveBeenCalledWith({
			to: '/chat/$agentId',
			params: { agentId: 'agent-2' },
		})
	})

	it('shows the failure message in a toast', () => {
		useOptions().onError(new Error('Agent not found.'))
		expect(state.toast.error).toHaveBeenCalledWith('Agent not found.')
		expect(state.navigate).not.toHaveBeenCalled()
	})
})
