import type { Page } from '@playwright/test'
import {
	callApi,
	createAgent,
	expect,
	openSidebar,
	type SavedAgent,
	test,
	openAgentDetails,
} from './fixtures'

const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })
const discard = (page: Page) => page.getByRole('button', { name: 'Discard', exact: true })
const description = (page: Page) => page.getByLabel('Description', { exact: true })

test('a version saved elsewhere does not wipe unsaved settings edits', async ({ page, member }) => {
	const agentId = await createAgent(page)
	const agentPath = `/api/v1/orgs/${member.orgId}/agents/${agentId}`
	await page.clock.install()
	await page.goto(`/settings/${agentId}`)
	await description(page).fill('still typing this')

	const { body } = await callApi<SavedAgent>({
		request: page.request,
		path: `${agentPath}/definition`,
	})
	const elsewhere = await callApi({
		request: page.request,
		method: 'POST',
		path: `${agentPath}/versions`,
		data: { definition: { ...body.definition, description: 'saved elsewhere' } },
	})
	expect(elsewhere.status).toBe(200)

	// Coming back to the tab refetches settings older than 30 seconds.
	const refetched = page.waitForResponse((r) => r.url().endsWith(`${agentPath}/settings`))
	await page.clock.fastForward(31_000)
	await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')))
	expect((await refetched).status()).toBe(200)

	await expect(page.getByText('Version 2 was saved while you were editing.')).toBeVisible()
	await expect(description(page)).toHaveValue('still typing this')
	await discard(page).click()
	await expect(description(page)).toHaveValue('saved elsewhere')
	await expect(page.getByText('Version 2', { exact: true })).toBeVisible()
	await expect(page.getByText('was saved while you were editing.')).toHaveCount(0)

	// An own save is not mistaken for someone else's.
	await description(page).fill('mine')
	await save(page).click()
	await expect(page.getByText('Version 3', { exact: true })).toBeVisible()
	await expect(page.getByText('was saved while you were editing.')).toHaveCount(0)
	await expect(description(page)).toHaveValue('mine')
	await expect(save(page)).toBeDisabled()
})

test("going back to another agent's settings does not carry edits over", async ({
	page,
	member: _,
	isMobile,
}) => {
	const run = crypto.randomUUID().slice(0, 8)
	const alpha = await createAgent(page, 'Assistant', `Alpha ${run}`)
	await createAgent(page, 'Assistant', `Beta ${run}`)
	await page.goto(`/settings/${alpha}`)
	const alphaEntry = await page.evaluate(() => history.length)
	// Within the app from here on: a page load would start the form afresh.
	await page.getByRole('link', { name: 'Chat', exact: true }).click()
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	await openSidebar(page, isMobile)
	await page.getByRole('link', { name: 'Agents', exact: true }).click()
	await expect(page).toHaveURL((url) => url.pathname === '/agents')
	// The phone sidebar stays open over the page after a link in it is followed.
	if (isMobile) await page.keyboard.press('Escape')
	await page.getByRole('link', { name: `Beta ${run}` }).click()
	await openAgentDetails(page)
	await page.getByRole('link', { name: 'All settings' }).first().click()
	await expect(page.getByRole('heading', { name: `Beta ${run} settings` })).toBeVisible()
	await description(page).fill('for Beta only')

	await page.evaluate((entry) => history.go(entry - history.length), alphaEntry)
	await expect(page.getByRole('heading', { name: `Alpha ${run} settings` })).toBeVisible()
	await expect(page.getByLabel('Name', { exact: true })).toHaveValue(`Alpha ${run}`)
	await expect(description(page)).not.toHaveValue('for Beta only')
	await expect(save(page)).toBeDisabled()
})

test('discard also drops the response schema text', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await page.getByRole('button', { name: /^Structured output/ }).click()
	const schema = page.getByLabel('Response schema (JSON Schema)')
	await schema.fill('{"type":"object","properties":{}}')
	await expect(page.getByText('Effective: On for scheduled')).toBeVisible()
	await discard(page).click()
	await expect(page.getByText('Effective: Off (all turns')).toBeVisible()
	await expect(schema).toHaveValue('')
})

test('pausing a schedule keeps the edit in progress', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Automations' }).click()
	const prompt = page.getByLabel('Prompt', { exact: true })
	await page.locator('#schedule-name').fill('Morning brief')
	await prompt.fill('say hi')
	await page.getByLabel('Schedule', { exact: true }).fill('every day at 09:00')
	await page.getByRole('button', { name: 'Add schedule' }).click()
	await expect(page.getByText('Schedule created')).toBeVisible()

	await page.getByRole('button', { name: 'Edit', exact: true }).click()
	await prompt.fill('a carefully rewritten prompt')
	await page.getByRole('button', { name: 'Pause', exact: true }).click()
	await expect(page.getByRole('button', { name: 'Resume' })).toBeVisible()
	await expect(prompt).toHaveValue('a carefully rewritten prompt')
	await page.getByRole('button', { name: 'Save schedule' }).click()
	await expect(page.getByRole('button', { name: 'Add schedule' })).toBeVisible()
	await expect(prompt).toHaveValue('')
})
