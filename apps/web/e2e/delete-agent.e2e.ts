import { agentPath, callApi, createAgent, expect, test } from './fixtures'

test('deleting an agent asks first, then removes it from the lists', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page, 'Assistant', 'Doomed Agent')

	await page.goto(`/settings/${agentId}`)
	await page.getByRole('button', { name: 'More actions' }).click()
	await page.getByRole('menuitem', { name: 'Delete agent' }).click()

	const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'))
	await expect(dialog).toContainText('Delete Doomed Agent?')
	await expect(dialog).toContainText('This cannot be undone.')
	// Cancelling keeps the agent.
	await dialog.getByRole('button', { name: 'Cancel' }).click()
	await expect(dialog).toBeHidden()
	await expect(page).toHaveURL(new RegExp(`/settings/${agentId}`))

	await page.getByRole('button', { name: 'More actions' }).click()
	await page.getByRole('menuitem', { name: 'Delete agent' }).click()
	await expect(dialog).toContainText('Delete Doomed Agent?')
	await dialog.getByRole('button', { name: 'Delete agent' }).click()

	// Deleting leaves the agent's page for the Agents list, where it is gone.
	await expect(page).toHaveURL(/\/agents$/)
	await expect(page.getByText('Doomed Agent', { exact: true })).toHaveCount(0)

	// And it is gone for the API too: a second delete is a 404, not a duplicate.
	const again = await callApi({
		request: page.request,
		method: 'DELETE',
		path: await agentPath(page, agentId),
	})
	expect(again.status).toBe(404)
})
