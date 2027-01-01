// Archiving, restoring and deleting an agent from where it is listed, without opening its settings.
import { createAgent, expect, test } from './fixtures'

test('an agent is archived, found, restored and deleted from the lists', async ({
	page,
	member: _,
}) => {
	await createAgent(page, 'Assistant', 'Passing Agent')
	const row = page.getByRole('main').getByRole('link', { name: 'Passing Agent' })
	const more = page.getByRole('button', { name: 'More actions for Passing Agent' })
	const dialog = page.getByRole('dialog')

	await page.goto('/agents')
	// The button is on screen without hovering anything, so touch can reach it.
	await expect(more).toBeVisible()
	await more.focus()
	await page.keyboard.press('Enter')
	await page.getByRole('menuitem', { name: 'Archive agent' }).click()
	await expect(row).toHaveCount(0)

	await page.getByRole('button', { name: /^Archived/ }).click()
	await expect(row).toBeVisible()
	await row.click()
	await expect(page.getByText('This agent is archived')).toBeVisible()

	await page.goto('/agents')
	await page.getByRole('button', { name: /^Archived/ }).click()
	await page.getByRole('button', { name: 'Restore Passing Agent' }).click()
	await expect(row).toHaveCount(0)
	await page.getByRole('button', { name: 'All', exact: true }).click()
	await expect(row).toBeVisible()

	await more.click()
	await page.getByRole('menuitem', { name: 'Delete agent' }).click()
	await expect(dialog).toContainText('Delete Passing Agent?')
	await dialog.getByRole('button', { name: 'Delete agent' }).click()
	await expect(row).toHaveCount(0)
})

test('the bottom of an agent’s settings archives and restores it', async ({ page, member: _ }) => {
	const agentId = await createAgent(page, 'Assistant', 'Settled Agent')
	await page.goto(`/settings/${agentId}`)
	const section = page.getByRole('region', { name: 'Archive or delete' })
	await section.getByRole('button', { name: 'Archive agent' }).click()
	await expect(page.getByRole('group', { name: 'Archive status' })).toBeVisible()
	await section.getByRole('button', { name: 'Restore agent' }).click()
	await expect(page.getByRole('group', { name: 'Archive status' })).toBeHidden()
	await expect(section.getByRole('button', { name: 'Delete agent' })).toBeVisible()
})
