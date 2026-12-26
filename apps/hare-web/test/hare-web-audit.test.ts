import { describe, expect, it, vi } from 'vitest'
import { loadImportPreview } from '../src/components/agent-export-import'
import { acquireAudioStream } from '../src/components/ai-elements/speech-input'
import { fetchLinkedAccounts } from '../src/components/linked-accounts'

function deferred<T>() {
	let resolve!: (value: T) => void
	let reject!: (reason?: unknown) => void
	const promise = new Promise<T>((res, rej) => {
		resolve = res
		reject = rej
	})
	return { promise, resolve, reject }
}

describe('ImportAgentDialog preview race guards', () => {
	it('discards stale file reads when superseded before JSON parsing', async () => {
		const readA = deferred<string>()
		const requestPreview = vi.fn(() => Promise.resolve({ name: 'A' }))
		let currentId = 1

		const taskA = loadImportPreview({
			readText: () => readA.promise,
			requestPreview,
			isCurrent: () => currentId === 1,
		})

		// User selects file B or closes the dialog before file A finishes reading.
		currentId = 2
		readA.resolve('{"name":"Agent A"}')

		expect(await taskA).toBeNull()
		expect(requestPreview).not.toHaveBeenCalled()
	})

	it('discards stale preview responses and errors when superseded mid-request', async () => {
		const previewA = deferred<{ name: string }>()
		const previewB = deferred<{ name: string }>()
		let currentId = 1

		const taskA = loadImportPreview({
			readText: () => Promise.resolve('{"id":"a"}'),
			requestPreview: () => previewA.promise,
			isCurrent: () => currentId === 1,
		})

		currentId = 2
		const taskB = loadImportPreview({
			readText: () => Promise.resolve('{"id":"b"}'),
			requestPreview: () => previewB.promise,
			isCurrent: () => currentId === 2,
		})

		previewB.resolve({ name: 'Agent B' })
		expect(await taskB).toEqual({
			ok: true,
			parsed: { id: 'b' },
			preview: { name: 'Agent B' },
		})

		// File A resolves/rejects late: must not surface.
		previewA.resolve({ name: 'Agent A' })
		expect(await taskA).toBeNull()

		currentId = 3
		const failA = deferred<{ name: string }>()
		const requestPreview = vi.fn(() => failA.promise)
		const taskFail = loadImportPreview({
			readText: () => Promise.resolve('{"id":"fail"}'),
			requestPreview,
			isCurrent: () => currentId === 3,
		})
		await vi.waitFor(() => expect(requestPreview).toHaveBeenCalledTimes(1))
		currentId = 4
		failA.reject(new Error('network error'))
		expect(await taskFail).toBeNull()
	})

	it('returns parsed payload and preview when current, or an error for invalid JSON', async () => {
		const invalid = await loadImportPreview({
			readText: () => Promise.resolve('{not-json'),
			requestPreview: vi.fn(),
			isCurrent: () => true,
		})
		expect(invalid).toEqual({ ok: false, message: 'That file is not valid JSON.' })
	})
})

describe('SpeechInput getUserMedia unmount/cancel race guard', () => {
	it('stops all MediaStream tracks and returns null when unmounted before getUserMedia resolves', async () => {
		const stopA = vi.fn()
		const stopB = vi.fn()
		const fakeStream = {
			getTracks: () => [{ stop: stopA }, { stop: stopB }],
		} as unknown as MediaStream

		const pendingStream = deferred<MediaStream>()
		let active = true

		const promise = acquireAudioStream({
			getUserMedia: () => pendingStream.promise,
			isActive: () => active,
		})

		// Component unmounts while permission prompt is still open.
		active = false
		pendingStream.resolve(fakeStream)

		const result = await promise
		expect(result).toBeNull()
		expect(stopA).toHaveBeenCalledTimes(1)
		expect(stopB).toHaveBeenCalledTimes(1)
	})

	it('returns the MediaStream without stopping tracks while still active', async () => {
		const stop = vi.fn()
		const fakeStream = {
			getTracks: () => [{ stop }],
		} as unknown as MediaStream

		const result = await acquireAudioStream({
			getUserMedia: () => Promise.resolve(fakeStream),
			isActive: () => true,
		})

		expect(result).toBe(fakeStream)
		expect(stop).not.toHaveBeenCalled()
	})
})

describe('LinkedAccounts out-of-order fetch guard', () => {
	it('ignores stale listAccounts responses and errors when superseded by a newer load', async () => {
		const first = deferred<{
			data?: Array<{ id: string }> | null
			error?: { message?: string } | null
		}>()
		const second = deferred<{
			data?: Array<{ id: string }> | null
			error?: { message?: string } | null
		}>()
		let currentLoad = 1

		const load1 = fetchLinkedAccounts({
			listAccounts: () => first.promise,
			isCurrent: () => currentLoad === 1,
		})

		currentLoad = 2
		const load2 = fetchLinkedAccounts({
			listAccounts: () => second.promise,
			isCurrent: () => currentLoad === 2,
		})

		second.resolve({ data: [{ id: 'acct-new' }] })
		expect(await load2).toEqual({ ok: true, accounts: [{ id: 'acct-new' }] })

		first.resolve({ data: [{ id: 'acct-stale' }] })
		expect(await load1).toBeNull()
	})

	it('returns error outcome only when still current', async () => {
		const failed = await fetchLinkedAccounts({
			listAccounts: () => Promise.resolve({ error: { message: 'Server unavailable' } }),
			isCurrent: () => true,
		})
		expect(failed).toEqual({ ok: false, message: 'Server unavailable' })

		const staleError = await fetchLinkedAccounts({
			listAccounts: () => Promise.reject(new Error('stale failure')),
			isCurrent: () => false,
		})
		expect(staleError).toBeNull()
	})
})
