import { expect, openSidebar, scrollUntilVisible, test } from './fixtures'
import { CROWDED_AGENTS, crowdedMember } from './seed'

test('the shell loads with the home dashboard and the org switcher', async ({
	page,
	member,
	isMobile,
}) => {
	await page.goto('/')
	await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible()
	await openSidebar(page, isMobile)
	await expect(page.getByRole('link', { name: 'Home' })).toBeVisible()
	await expect(page.getByRole('link', { name: 'Agents' })).toBeVisible()
	await expect(page.getByRole('link', { name: 'Members' })).toBeVisible()

	// Create a second org, which becomes active, then switch back to the personal one.
	await page
		.getByRole('button', { name: new RegExp(member.user.name) })
		.first()
		.click()
	await page.getByRole('menuitem', { name: 'Create organization' }).click()
	await page.getByLabel('Name').fill('Second org')
	await page
		.getByRole('button', { name: /create/i })
		.last()
		.click()
	await openSidebar(page, isMobile)
	const switcher = page.getByRole('button', { name: /Second org/ }).first()
	await expect(switcher).toBeVisible()
	await switcher.click()
	await page.getByRole('menuitem', { name: member.user.name }).click()
	await openSidebar(page, isMobile)
	await expect(
		page.getByRole('button', { name: new RegExp(member.user.name) }).first(),
	).toBeVisible()
})

test('a long agents list scrolls to its last agent', async ({ page, context }) => {
	// Read-only, so every run shares the one crowded member.
	await context.addCookies([(await crowdedMember()).cookie])
	await page.goto('/agents')
	const agents = page.getByRole('link', { name: /Seeded agent/ })
	await expect(agents).toHaveCount(CROWDED_AGENTS)
	await scrollUntilVisible(page, agents.last())
})
