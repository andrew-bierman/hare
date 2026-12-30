import type { Page } from '@playwright/test'
import { createAgent, expect, test } from './fixtures'

/** The stub model calls this tool with this input, then answers with the tool's result. */
const ASK_TO_SEARCH = 'call:web_search:{"query":"hare"}'
const RESULT = 'result for hare'

const thread = (page: Page) => page.getByRole('log')
const question = (page: Page) => thread(page).getByText(/^Can I .*\?$/)

/** An agent whose web search waits for approval, saved through the settings page, with its chat open. */
async function openAskingChat(page: Page) {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Capabilities' }).click()
	const toolSearch = page.getByRole('switch', { name: 'Tool search' })
	if (await toolSearch.isChecked()) await toolSearch.click()
	await expect(toolSearch).not.toBeChecked()
	await page.getByRole('combobox', { name: 'Web search', exact: true }).click()
	await page.getByRole('option', { name: 'Ask', exact: true }).click()
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Version 2', { exact: true })).toBeVisible()
	await openChat(page, agentId)
	return agentId
}

async function openChat(page: Page, agentId: string) {
	await page.goto(`/chat/${agentId}`)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
}

async function askToSearch(page: Page) {
	const box = page.getByRole('textbox', { name: 'Message' })
	await box.fill(ASK_TO_SEARCH)
	await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeEnabled()
	await box.press('Enter')
	await expect(question(page)).toBeVisible()
	// Nothing ran while the question is open.
	await expect(thread(page).getByText(RESULT)).toHaveCount(0)
}

test('an approved tool call runs once, and a reload keeps the question until then', async ({
	page,
	member: _,
}) => {
	const agentId = await openAskingChat(page)
	await askToSearch(page)
	await openChat(page, agentId)
	await expect(question(page)).toBeVisible()
	await expect(thread(page).getByText(RESULT)).toHaveCount(0)

	await thread(page).getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(thread(page).getByText('Approved', { exact: true })).toBeVisible()
	await expect(question(page)).toHaveCount(0)
	await expect(thread(page).getByText(RESULT).first()).toBeVisible()

	// One call and one answer, and still so once the thread is read back.
	await expect(thread(page).getByText('Searched the web', { exact: true })).toHaveCount(1)
	await openChat(page, agentId)
	await expect(thread(page).getByText('Searched the web', { exact: true })).toHaveCount(1)
	await expect(question(page)).toHaveCount(0)
})

test('a denied tool call does not run', async ({ page, member: _ }) => {
	const agentId = await openAskingChat(page)
	await askToSearch(page)
	await thread(page).getByRole('button', { name: 'Deny', exact: true }).click()
	// The page says "Denied" at once; the call's own status changes only when the agent has refused it.
	const denied = thread(page).getByRole('button', { name: 'Did not search the web' })
	await expect(denied).toBeVisible()
	await openChat(page, agentId)
	await expect(denied).toBeVisible()
	await expect(question(page)).toHaveCount(0)
	await expect(thread(page).getByRole('button', { name: 'Approve', exact: true })).toHaveCount(0)
	await expect(thread(page).getByText(RESULT)).toHaveCount(0)
})

test('the question shows even when it arrives after the tool call', async ({ page, member: _ }) => {
	// The call and its approval request are separate frames. Holding back the request lets the page draw the
	// call first, as it does on a slow connection.
	let heldBack = 0
	await page.routeWebSocket(/\/agents\/hare-chat\//, (ws) => {
		let queue = Promise.resolve()
		ws.connectToServer().onMessage((frame) => {
			const isRequest = frame.includes('tool-approval-request')
			if (isRequest) heldBack++
			queue = queue.then(async () => {
				if (isRequest) await new Promise((resolve) => setTimeout(resolve, 1_000))
				ws.send(frame)
			})
		})
	})
	await openAskingChat(page)
	await askToSearch(page)
	expect(heldBack).toBeGreaterThan(0)
})

test('code that reaches an Ask tool pauses, shows its arguments, and runs once approved', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Capabilities' }).click()
	const toolSearch = page.getByRole('switch', { name: 'Tool search' })
	if (await toolSearch.isChecked()) await toolSearch.click()
	await page.getByRole('combobox', { name: 'Web search', exact: true }).click()
	await page.getByRole('option', { name: 'Ask', exact: true }).click()
	await page.getByRole('combobox', { name: 'Code execution', exact: true }).click()
	await page.getByRole('option', { name: 'Always', exact: true }).click()
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Version 2', { exact: true })).toBeVisible()
	await page.reload()
	await page.getByRole('tab', { name: 'Capabilities' }).click()
	await expect(page.getByRole('combobox', { name: 'Code execution', exact: true })).toHaveText(
		'Always',
	)
	await openChat(page, agentId)

	const code = "async () => (await tools.web_search({ query: 'hare code' })).results[0]"
	const box = page.getByRole('textbox', { name: 'Message' })
	await box.fill(`call:execute:${JSON.stringify({ code })}`)
	await expect(page.getByRole('button', { name: 'Submit', exact: true })).toBeEnabled()
	await box.press('Enter')

	const ask = thread(page).getByText(/^Allow this code to run web search\?$/)
	await expect(ask).toBeVisible()
	await expect(thread(page).locator('pre').filter({ hasText: '"hare code"' }).first()).toBeVisible()
	await thread(page).getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(ask).toHaveCount(0)
	await expect(
		thread(page)
			.getByText(/result for hare code/)
			.first(),
	).toBeVisible()
})
