import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface UpdateToastOptions {
	id: string
	duration: number
	action: { label: string; onClick: () => void }
}

const toastMock = vi.hoisted(() => vi.fn<(message: string, options: UpdateToastOptions) => void>())

vi.mock('sonner', () => ({ toast: toastMock }))

const RELOAD_KEY = 'hare:chunk-reload'

function setupBrowser(initialStorage: Record<string, string> = {}) {
	const storage = new Map(Object.entries(initialStorage))
	const sessionStorage = {
		getItem: vi.fn((key: string) => storage.get(key) ?? null),
		setItem: vi.fn((key: string, value: string) => {
			storage.set(key, value)
		}),
	}
	const assign = vi.fn()
	const reload = vi.fn()
	const listeners = new Map<string, Set<(event: unknown) => void>>()
	const addEventListener = vi.fn((type: string, listener: (event: unknown) => void) => {
		const set = listeners.get(type) ?? new Set()
		set.add(listener)
		listeners.set(type, set)
	})
	const removeEventListener = vi.fn((type: string, listener: (event: unknown) => void) => {
		listeners.get(type)?.delete(listener)
	})
	const location = { assign, reload }
	vi.stubGlobal('window', { location, addEventListener, removeEventListener })
	vi.stubGlobal('sessionStorage', sessionStorage)
	return {
		storage,
		sessionStorage,
		assign,
		reload,
		listeners,
		addEventListener,
		removeEventListener,
	}
}

function preloadErrorEvent() {
	return { preventDefault: vi.fn() }
}

async function loadModule() {
	vi.resetModules()
	return import('../src/lib/app-version-client')
}

beforeEach(() => {
	toastMock.mockReset()
})

afterEach(() => {
	vi.unstubAllGlobals()
	vi.restoreAllMocks()
})

describe('app version client without a window', () => {
	it('keeps SSR paths safe no-ops', async () => {
		vi.stubGlobal('window', undefined)
		const app = await loadModule()
		expect(app.isUpdatePending()).toBe(false)
		expect(app.handleStaleDeployError()).toBe(false)
		expect(() => app.registerDraftFlush(() => undefined)()).not.toThrow()
		expect(() => app.installStaleDeployListeners()()).not.toThrow()
		expect(toastMock).not.toHaveBeenCalled()
	})
})

describe('app version client reload and draft flushing', () => {
	it('flushes every registered draft, ignoring failures, and unregisters cleanly', async () => {
		const browser = setupBrowser()
		const app = await loadModule()
		const first = vi.fn()
		const second = vi.fn(() => {
			throw new Error('Storage quota exceeded')
		})
		const third = vi.fn()
		const unregisterFirst = app.registerDraftFlush(first)
		const unregisterSecond = app.registerDraftFlush(second)
		app.registerDraftFlush(third)

		app.reloadApp()
		expect(first).toHaveBeenCalledTimes(1)
		expect(second).toHaveBeenCalledTimes(1)
		expect(third).toHaveBeenCalledTimes(1)
		expect(browser.reload).toHaveBeenCalledTimes(1)
		expect(browser.assign).not.toHaveBeenCalled()

		unregisterFirst()
		unregisterFirst()
		unregisterSecond()
		app.reloadApp('/agents/next')
		expect(first).toHaveBeenCalledTimes(1)
		expect(second).toHaveBeenCalledTimes(1)
		expect(third).toHaveBeenCalledTimes(2)
		expect(browser.assign).toHaveBeenCalledWith('/agents/next')
		expect(browser.reload).toHaveBeenCalledTimes(1)
	})

	it('reloads once for a stale deploy, then falls back to the update toast inside the guard window', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(1_000_000)
		const browser = setupBrowser()
		const app = await loadModule()
		expect(app.handleStaleDeployError()).toBe(true)
		expect(browser.storage.get(RELOAD_KEY)).toBe('1000000')
		expect(browser.reload).toHaveBeenCalledTimes(1)
		expect(app.isUpdatePending()).toBe(true)

		// A second stale error inside the guard window does not reload again; it shows one persistent toast.
		vi.spyOn(Date, 'now').mockReturnValue(1_030_000)
		expect(app.handleStaleDeployError()).toBe(false)
		expect(browser.reload).toHaveBeenCalledTimes(1)
		expect(toastMock).toHaveBeenCalledTimes(1)
		const [toastMessage, toastOptions] = toastMock.mock.calls[0] ?? []
		expect(toastMessage).toBe('A new version of Hare is available')
		expect(toastOptions?.id).toBe('hare-update')
		expect(toastOptions?.duration).toBe(Number.POSITIVE_INFINITY)
		expect(toastOptions?.action.label).toBe('Reload')

		// Repeated stale errors keep the same single toast.
		expect(app.handleStaleDeployError()).toBe(false)
		expect(toastMock).toHaveBeenCalledTimes(1)

		const flush = vi.fn()
		app.registerDraftFlush(flush)
		toastOptions?.action.onClick()
		expect(flush).toHaveBeenCalledTimes(1)
		expect(browser.reload).toHaveBeenCalledTimes(2)

		// Once the guard window passes, a stale deploy can reload automatically again.
		vi.spyOn(Date, 'now').mockReturnValue(1_030_000 + 60_000)
		expect(app.handleStaleDeployError('/fresh')).toBe(true)
		expect(browser.assign).toHaveBeenCalledWith('/fresh')
		expect(browser.storage.get(RELOAD_KEY)).toBe(String(1_030_000 + 60_000))
	})

	it('still reloads when sessionStorage throws', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(5_000_000)
		const browser = setupBrowser()
		browser.sessionStorage.getItem.mockImplementation(() => {
			throw new Error('Storage blocked')
		})
		browser.sessionStorage.setItem.mockImplementation(() => {
			throw new Error('Storage blocked')
		})
		const app = await loadModule()
		expect(app.handleStaleDeployError()).toBe(true)
		expect(browser.reload).toHaveBeenCalledTimes(1)
	})
})

describe('stale deploy preload listener', () => {
	it('cancels the preload event only when it triggers a recovery reload', async () => {
		vi.spyOn(Date, 'now').mockReturnValue(2_000_000)
		const browser = setupBrowser()
		const app = await loadModule()
		const unsubscribe = app.installStaleDeployListeners()
		expect(browser.addEventListener).toHaveBeenCalledWith('vite:preloadError', expect.any(Function))
		const listener = [...(browser.listeners.get('vite:preloadError') ?? [])][0]
		expect(listener).toBeTypeOf('function')

		const firstEvent = preloadErrorEvent()
		listener?.(firstEvent)
		expect(firstEvent.preventDefault).toHaveBeenCalledTimes(1)
		expect(browser.reload).toHaveBeenCalledTimes(1)

		const blockedEvent = preloadErrorEvent()
		listener?.(blockedEvent)
		expect(blockedEvent.preventDefault).not.toHaveBeenCalled()
		expect(browser.reload).toHaveBeenCalledTimes(1)
		expect(toastMock).toHaveBeenCalledTimes(1)

		unsubscribe()
		expect(browser.removeEventListener).toHaveBeenCalledWith('vite:preloadError', listener)
	})
})
