import { agentPath, callApi, createAgent, expect, type SavedAgent, test } from './fixtures'

test('a background sub-agent shows in the task tray, then its result as a task card', async ({
	page,
	member,
}) => {
	expect(member.orgId).toBeTruthy()
	const helper = await createAgent(page, 'Assistant', 'Helper')
	const lead = await createAgent(page, 'Assistant', 'Lead')
	const path = await agentPath(page, lead)
	const { body } = await callApi<SavedAgent>({ request: page.request, path: `${path}/definition` })
	const saved = await callApi({
		request: page.request,
		method: 'POST',
		path: `${path}/versions`,
		data: {
			definition: {
				...body.definition,
				subAgents: { agents: [{ agentId: helper, mode: 'background' }] },
			},
		},
	})
	expect(saved.status).toBe(200)
	await page.goto(`/chat/${lead}`)
	const box = page.getByRole('textbox', { name: 'Message' })
	await box.fill('call:delegate:{"worker":"helper","tasks":["answer slowly"]}')
	await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeEnabled()
	await box.press('Enter')

	const log = page.getByRole('log')
	const tray = page.getByRole('region', { name: 'Running tasks' })
	await tray.getByRole('button', { name: /^Working on/ }).click()
	await expect(tray.getByRole('button', { name: 'Stop' })).toBeVisible()
	await expect(box).toBeEditable()
	await expect(log.getByText('Helper finished')).toBeVisible()
	await expect(log.getByText(/Background task "Helper"/)).toBeHidden()
})
