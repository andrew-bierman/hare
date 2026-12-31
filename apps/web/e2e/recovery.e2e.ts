import type { Page } from '@playwright/test'
import { createAgent, expect, openSidebar, test } from './fixtures'
import { adminMember } from './seed'

// The failures under test are 500 answers, which the browser logs as errors.
test.use({ allowConsoleErrors: true })

/** Answers a request with 500 until `recover`. */
async function failing(page: Page, api: RegExp) {
	let broken = true
	// Only API requests: the page URL itself can end with the same suffix (the /provider-keys
	// page), and answering its document load with the JSON body would replace the app with it.
	await page.route(
		(url) => url.pathname.startsWith('/api/') && api.test(url.pathname),
		(route) =>
			broken
				? route.fulfill({ status: 500, json: { error: 'INTERNAL', message: 'It broke.' } })
				: route.fallback(),
	)
	return {
		recover: () => {
			broken = false
		},
	}
}

const MEMBER_PAGES = [
	{
		path: '/members',
		api: /\/orgs\/[^/]+\/members$/,
		title: 'Could not load members',
		shows: 'Pending invites',
	},
	{
		path: '/usage',
		api: /\/orgs\/[^/]+\/usage$/,
		title: 'Could not load usage summary',
		shows: "Today's spend by agent",
	},
	{
		path: '/usage',
		api: /\/usage\/ledger$/,
		title: 'Could not load ledger entries',
		shows: 'Page 1 of',
	},
	{
		path: '/connected-apps',
		api: /\/me\/connected-apps$/,
		title: 'Could not load connected apps',
		shows: 'No connected apps',
	},
]

const ADMIN_PAGES = [
	{
		path: '/admin',
		api: /\/admin\/orgs$/,
		title: 'Could not load organizations',
		shows: 'Balance (USD)',
	},
	{
		path: '/admin',
		api: /\/admin\/reconcile-runs$/,
		title: 'Could not load reconcile runs',
		shows: 'No reconcile runs recorded yet.',
	},
]

/** Opens the page, waits for its error, and then has Try again bring the data. */
async function recovers(options: {
	page: Page
	target: { api: RegExp; title: string; shows: string }
	open: () => Promise<unknown>
}) {
	const { page, target, open } = options
	const { recover } = await failing(page, target.api)
	await open()
	const title = page.getByText(target.title, { exact: true })
	// The page asks a few times by itself before it gives up.
	await expect(title).toBeVisible({ timeout: 30_000 })
	await expect(page.getByText('It broke.', { exact: true })).toBeVisible()
	recover()
	await page.getByRole('button', { name: 'Try again' }).click()
	await expect(title).toHaveCount(0)
	await expect(page.getByText(target.shows).first()).toBeVisible()
}

for (const target of MEMBER_PAGES)
	test(`Try again recovers from: ${target.title}`, async ({ page, member: _ }) => {
		await recovers({ page, target, open: () => page.goto(target.path) })
	})

for (const target of ADMIN_PAGES)
	test(`Try again recovers from: ${target.title}`, async ({ page, context }) => {
		await context.addCookies([(await adminMember()).cookie])
		await recovers({ page, target, open: () => page.goto(target.path) })
	})

test('Try again recovers from: Could not load agents', async ({ page, isMobile, member: _ }) => {
	// A full page load brings the agents along, so come from another page.
	await page.goto('/connected-apps')
	await recovers({
		page,
		target: {
			api: /\/orgs\/[^/]+\/agents$/,
			title: 'Could not load agents',
			shows: 'No agents yet',
		},
		open: async () => {
			await openSidebar(page, isMobile)
			await page.getByRole('link', { name: 'Agents', exact: true }).click()
			// The sidebar stays open over the page on phones.
			if (isMobile) await page.keyboard.press('Escape')
		},
	})
})

test('a refetch after a failed agent list keeps the open chat', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	const { recover } = await failing(page, /\/orgs\/[^/]+\/agents$/)
	await page.goto(`/chat/${agentId}`)
	const message = page.getByRole('textbox', { name: 'Message' })
	await message.fill('half a thought')
	// Coming back to the tab asks for the list again.
	const refetched = page.waitForResponse(
		(response) => /\/agents$/.test(new URL(response.url()).pathname) && response.ok(),
	)
	recover()
	await expect(async () => {
		await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
		await expect(page.getByRole('heading', { level: 1, name: 'Assistant' })).toBeVisible({
			timeout: 2_000,
		})
	}).toPass()
	await refetched
	await expect(message).toHaveValue('half a thought')
})

test('Try again recovers the parts of a page that load by themselves', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	const parts = [
		{
			path: '/provider-keys',
			api: /\/provider-keys$/,
			title: 'Could not load provider keys',
			shows: 'No provider keys yet.',
		},
		{
			path: '/account',
			api: /\/list-accounts$/,
			title: 'Could not load linked accounts',
			shows: 'Sign-in methods connected to your account.',
		},
		{
			path: `/settings/${agentId}`,
			tab: 'Automations',
			api: /\/webhook$/,
			title: 'Could not load webhook settings',
			shows: 'No webhook endpoint is configured for this agent.',
		},
	]
	for (const target of parts) {
		await recovers({
			page,
			target,
			open: async () => {
				await page.goto(target.path)
				if (target.tab) await page.getByRole('tab', { name: target.tab }).click()
			},
		})
		await page.unrouteAll()
	}
})

test('an invite link the browser will not copy is shown to copy by hand', async ({
	page,
	member: _,
}) => {
	await page.addInitScript(() => {
		navigator.clipboard.writeText = () =>
			Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'))
	})
	await page.goto('/members')
	await page.getByRole('button', { name: 'Create invite link' }).click()
	const link = page.getByLabel('Copy this link yourself')
	await expect(link).toBeFocused()
	await expect(link).toHaveValue(/\/invite\/[\w-]+$/)
	// All of it is selected, so the copy shortcut takes the whole link.
	expect(
		await link.evaluate(
			(el: HTMLInputElement) => el.selectionStart === 0 && el.selectionEnd === el.value.length,
		),
	).toBe(true)
})
