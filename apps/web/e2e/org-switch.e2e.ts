import type { Page } from '@playwright/test'
import { createAgent, expect, openSidebar, test } from './fixtures'

const run = crypto.randomUUID().slice(0, 8)
const SECOND_ORG = `Second org ${run}`
const BOT = `Personal bot ${run}`

const orgSwitcher = (page: Page) =>
	page.locator('[data-slot="sidebar-header"]').getByRole('button').first()
const agentRow = (page: Page, name: string) =>
	page.locator('[data-slot="item"]').filter({ hasText: name })

async function createOrg(options: { page: Page; isMobile: boolean; name: string }) {
	const { page, isMobile, name } = options
	await openSidebar(page, isMobile)
	await orgSwitcher(page).click()
	await page.getByRole('menuitem', { name: 'Create organization' }).click()
	const dialog = page.getByRole('dialog', { name: 'Create organization' })
	await dialog.getByLabel('Name').fill(name)
	await dialog.getByRole('button', { name: 'Create', exact: true }).click()
	await expect(dialog).toBeHidden()
}

async function switchOrg(options: { page: Page; isMobile: boolean; name: string }) {
	const { page, isMobile, name } = options
	await openSidebar(page, isMobile)
	await orgSwitcher(page).click()
	await page.getByRole('menuitem', { name }).click()
}

test('switching organization changes what the pages show, without a reload', async ({
	page,
	member,
	isMobile,
}) => {
	await createAgent(page, 'Assistant', BOT)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()

	// The new org is active, and the open chat belongs to the other one: the agents list replaces it.
	await createOrg({ page, isMobile, name: SECOND_ORG })
	await expect(page).toHaveURL((url) => url.pathname === '/agents')
	await expect(page.getByText('No agents yet')).toBeVisible()
	await expect(agentRow(page, BOT)).toHaveCount(0)

	// Landing on the list closes the phone sidebar. Wait for that, or the next open finds it mid-close.
	await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeHidden()
	await switchOrg({ page, isMobile, name: member.user.name })
	await expect(agentRow(page, BOT)).toHaveCount(1)
	await switchOrg({ page, isMobile, name: SECOND_ORG })
	await expect(page.getByText('No agents yet')).toBeVisible()
})

test.describe('refused switch', () => {
	// The refused request is logged by the browser.
	test.use({ allowConsoleErrors: true })

	test('says so and stays on the current organization', async ({ page, member, isMobile }) => {
		await page.goto('/agents')
		await createOrg({ page, isMobile, name: SECOND_ORG })
		await openSidebar(page, isMobile)
		await expect(orgSwitcher(page)).toContainText(SECOND_ORG)
		await page.route('**/api/auth/organization/set-active', (route) =>
			route.fulfill({ status: 500, json: { message: 'Switching is down.' } }),
		)
		await switchOrg({ page, isMobile, name: member.user.name })
		await expect(page.getByText('Switching is down.')).toBeVisible()
		await openSidebar(page, isMobile)
		await expect(orgSwitcher(page)).toContainText(SECOND_ORG)
	})
})
