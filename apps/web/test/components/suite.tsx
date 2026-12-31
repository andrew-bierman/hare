// Renders each fixture at phone and tablet widths and runs the shared overflow detector on it.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { TooltipProvider } from '@/components/ui/tooltip'
import { detectOverflow } from '../../e2e/overflow-detector'
import { fakeApi } from './fake-api'
import { type Fixture, fixtureId } from './fixture'
import { KNOWN_FAILURES, type Width } from './known-failures'

const VIEWPORTS: { width: Width; height: number }[] = [
	{ width: 320, height: 740 },
	{ width: 390, height: 844 },
	{ width: 768, height: 1024 },
]

let root: Root | undefined
let queryClient: QueryClient | undefined

async function mount(node: ReactNode) {
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
	})
	const router = createRouter({
		routeTree: createRootRoute({
			component: () => <div className="min-w-0 p-4">{node}</div>,
			notFoundComponent: () => null,
		}),
		history: createMemoryHistory({ initialEntries: ['/'] }),
	})
	await router.load()
	const host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
	root.render(
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>
				<RouterProvider router={router as never} />
			</TooltipProvider>
		</QueryClientProvider>,
	)
}

function isShown(ready: Fixture['ready']) {
	if (typeof ready !== 'string') return document.querySelector(ready.selector) !== null
	const fields = [...document.querySelectorAll('input, textarea')]
	return (
		document.body.textContent.includes(ready) ||
		fields.some((field) => (field as HTMLInputElement).value.includes(ready))
	)
}

async function settle() {
	await document.fonts.ready
	await new Promise<void>((resolve) => {
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	})
}

async function scan(fixture: Fixture) {
	fakeApi(fixture.api ?? [])
	await mount(fixture.render())
	if (fixture.act) await fixture.act()
	await vi.waitFor(
		() => {
			if (isShown(fixture.ready)) return
			const shown = document.body.textContent.slice(0, 600)
			throw new Error(`never showed ${JSON.stringify(fixture.ready)}; on screen: ${shown}`)
		},
		{ timeout: 5_000 },
	)
	await settle()
	return detectOverflow({ strict: true }).issues
}

export function overflowSuite(fixtures: Fixture[]) {
	afterEach(() => {
		root?.unmount()
		queryClient?.clear()
		document.body.replaceChildren()
		document.body.removeAttribute('style')
		localStorage.clear()
		sessionStorage.clear()
		vi.unstubAllGlobals()
		fakeApi([])
	})

	for (const viewport of VIEWPORTS) {
		describe(`${viewport.width}px`, () => {
			test.each(fixtures.map((fixture) => [fixtureId(fixture), fixture] as const))(
				'%s',
				async (id, fixture) => {
					await page.viewport(viewport.width, viewport.height)
					const issues = await scan(fixture)
					const report = issues
						.map((i) => `  [${i.kind}] ${i.selector}: ${i.detail} | ${i.text}`)
						.join('\n')
					if (KNOWN_FAILURES[id]?.includes(viewport.width)) {
						expect(
							issues.length,
							`${id} no longer overflows at ${viewport.width}px: remove it from known-failures.ts`,
						).toBeGreaterThan(0)
					} else {
						expect(issues.length, `${id} overflows at ${viewport.width}px\n${report}`).toBe(0)
					}
				},
			)
		})
	}
}
