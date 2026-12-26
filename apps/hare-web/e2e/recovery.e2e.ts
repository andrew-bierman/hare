import type { Page } from '@playwright/test'
import { expect, openSidebar, test } from './fixtures'
import { adminMember } from './seed'

// The failures under test are 500 answers, which the browser logs as errors.
test.use({ allowConsoleErrors: true })

/** Answers a request with 500 until `recover`. */
async function failing(page: Page, api: RegExp) {
	let broken = true
	await page.route(
		(url) => api.test(url.pathname),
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
		},
	})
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
