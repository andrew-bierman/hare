import { exports } from 'cloudflare:workers'
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LandingPage } from '../src/components/landing-page'
import { routeTree } from '../src/routeTree.gen'
import { Route as PrivacyRoute } from '../src/routes/privacy'
import { Route as SupportRoute } from '../src/routes/support'

interface RouteLike {
	options?: { id?: string }
	children?: RouteLike[] | Record<string, RouteLike>
}

const routeId = (route: RouteLike) => route.options?.id ?? ''
const routeChildren = (route: RouteLike) =>
	Array.isArray(route.children) ? route.children : Object.values(route.children ?? {})

const rootChildren = routeChildren(routeTree as unknown as RouteLike)
const rootChildIds = rootChildren.map(routeId)

function pageElement(path: string, component: () => React.ReactElement) {
	const rootRoute = createRootRoute({ component: () => createElement(Outlet) })
	const pageRoute = createRoute({
		getParentRoute: () => rootRoute,
		path,
		component,
	})
	const router = createRouter({
		routeTree: rootRoute.addChildren([pageRoute]),
		history: createMemoryHistory({ initialEntries: [path] }),
	})
	return { router }
}

async function renderPage(path: string, component: () => React.ReactElement) {
	const { router } = pageElement(path, component)
	await router.load()
	return renderToStaticMarkup(createElement(RouterProvider, { router }))
}

describe('public privacy and support pages', () => {
	it('are top-level routes in the generated route tree, outside the signed-in shell', () => {
		expect(rootChildIds).toContain('/privacy')
		expect(rootChildIds).toContain('/support')
		const appRoute = rootChildren.find((child) => routeId(child) === '/_app')
		const appChildIds = routeChildren(appRoute ?? {}).map(routeId)
		expect(appChildIds).not.toContain('/privacy')
		expect(appChildIds).not.toContain('/support')
		expect(PrivacyRoute.options.beforeLoad).toBeUndefined()
		expect(SupportRoute.options.beforeLoad).toBeUndefined()
	})

	it('renders /privacy without a session and links to support and sign-in', async () => {
		const html = await renderPage(
			'/privacy',
			PrivacyRoute.options.component as () => React.ReactElement,
		)
		expect(html).toContain('Privacy Policy')
		expect(html).toContain('href="/support"')
		expect(html).toContain('href="/sign-in"')
	})

	it('renders /support without a session and links to privacy and the issue tracker', async () => {
		const html = await renderPage(
			'/support',
			SupportRoute.options.component as () => React.ReactElement,
		)
		expect(html).toContain('Support')
		expect(html).toContain('href="/privacy"')
		expect(html).toContain('https://github.com/andrew-bierman/hare/issues')
	})

	it('links both routes from the landing page footer', async () => {
		const html = await renderPage('/', () =>
			createElement(LandingPage, { data: { launched: false } }),
		)
		const footer = html.slice(html.indexOf('<footer'))
		expect(footer).toContain('href="/privacy"')
		expect(footer).toContain('href="/support"')
	})

	it('links both routes from the sign-in page', async () => {
		const source = (await import('../src/routes/sign-in.tsx?raw')).default as string
		expect(source).toContain('to="/privacy"')
		expect(source).toContain('to="/support"')
	})

	it('serves both pages with 200 HTML to a signed-out request', async () => {
		const privacy = await exports.default.fetch('https://hare.test/privacy', {
			redirect: 'manual',
		})
		expect(privacy.status).toBe(200)
		const privacyHtml = await privacy.text()
		expect(privacyHtml).toContain('Privacy Policy')
		expect(privacyHtml).toContain('href="/support"')

		const support = await exports.default.fetch('https://hare.test/support', {
			redirect: 'manual',
		})
		expect(support.status).toBe(200)
		const supportHtml = await support.text()
		expect(supportHtml).toContain('Support')
		expect(supportHtml).toContain('href="/privacy"')

		const signIn = await exports.default.fetch('https://hare.test/sign-in', {
			redirect: 'manual',
		})
		expect(signIn.status).toBe(200)
		const signInHtml = await signIn.text()
		expect(signInHtml).toContain('href="/privacy"')
		expect(signInHtml).toContain('href="/support"')

		const home = await exports.default.fetch('https://hare.test/', { redirect: 'manual' })
		expect(home.status).toBe(200)
		const homeHtml = await home.text()
		const footer = homeHtml.slice(homeHtml.indexOf('<footer'))
		expect(footer).toContain('href="/privacy"')
		expect(footer).toContain('href="/support"')
	}, 180_000)
})
