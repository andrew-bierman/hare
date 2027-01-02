import {
	agentPath,
	BASE_URL,
	callApi,
	createAgent,
	expect,
	GATED_WORKFLOW,
	joinOrg,
	saveWorkflows,
	scrollUntilVisible,
	sendEvent,
	test,
} from './fixtures'
import { claimMember } from './seed'

const SETUP_TEMPLATES = new Set(['Support', 'Voice Assistant', 'MCP Connector', 'Hare Guide'])

test('every template creates an agent, and the dialog works on a phone', async ({
	page,
	member: _,
}) => {
	await page.goto('/agents')
	await page.getByRole('button', { name: 'New agent' }).first().click()
	const dialog = page.getByRole('dialog')
	const options = dialog.getByRole('radio')
	await expect(options.first()).toBeVisible()
	const templates = await dialog
		.locator('label[for^="template-"] [data-slot=field-label]')
		.allTextContents()
	expect(templates.length).toBeGreaterThan(0)
	// A template takes four to six seconds on CI, so ten no longer fit in the default 60s.
	test.setTimeout(30_000 + templates.length * 10_000)
	// One radio per template label, no more and no fewer.
	await expect(dialog.getByRole('radio')).toHaveCount(templates.length)
	// The fields scroll inside the dialog; Create agent stays on screen.
	await expect(dialog.getByRole('button', { name: 'Create agent' })).toBeInViewport()
	await scrollUntilVisible(page, options.last(), options.first())
	// The model picker lists the catalog (seeded as the hourly refresh writes it), never an empty list.
	await dialog.getByRole('button', { name: 'Advanced' }).click()
	await dialog.getByRole('combobox').click()
	await expect(page.getByRole('option').first()).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(page.getByRole('option')).toHaveCount(0)

	for (const template of templates) {
		if (!(await dialog.isVisible()))
			await page.getByRole('button', { name: 'New agent' }).first().click()
		await dialog.getByText(template, { exact: true }).click()
		await dialog.getByLabel('Name').fill(`My ${template}`)
		await dialog.getByRole('button', { name: 'Create agent' }).click()
		await expect(dialog).toBeHidden()
		await page.waitForURL(/\/chat\/agent_[A-Za-z0-9_-]+(\?|$)/)
		expect(page.url()).toMatch(/\/chat\/agent_[A-Za-z0-9_-]+(\?|$)/)
		const isPhone = (page.viewportSize()?.width ?? 800) < 768
		if (isPhone) {
			// Voice Assistant ships with voice enabled, so Setup finishes immediately and switches to Chat.
			if (template === 'Voice Assistant') {
				await expect(page.getByRole('tab', { name: 'Chat' })).toHaveAttribute(
					'aria-selected',
					'true',
				)
			}
			await page.getByRole('tab', { name: 'Configure' }).click()
		}
		await expect(page.getByRole('group', { name: 'Agent' }).getByLabel('Name')).toHaveValue(
			`My ${template}`,
		)
		if (SETUP_TEMPLATES.has(template)) {
			await expect(page.getByText('Setup', { exact: true })).toBeVisible()
		}
		await page.goto('/')
	}
})

test('the first click after a slow page load still opens the New agent dialog', async ({
	page,
	member: _,
}) => {
	// The page's code arrives, then takes its time to run: the network is quiet before hydration.
	await page.route('**/src/routes/_app/agents.tsx?tsr-split=component', async (route) => {
		const response = await route.fetch()
		const body = `await new Promise((resolve) => setTimeout(resolve, 3_000))\n${await response.text()}`
		await route.fulfill({ response, body })
	})
	await page.goto('/agents')
	await page.getByRole('button', { name: 'New agent' }).first().click()
	await expect(page.getByRole('dialog')).toBeVisible()
})

test('a paused agent starts nothing until it is resumed with its history', async ({
	browser,
	page,
	request,
	member: owner,
}) => {
	const agentId = await createAgent(page, 'Assistant', 'Sleeper')
	const thread = page.getByRole('log')
	await page.getByRole('textbox', { name: 'Message' }).fill('echo:before the pause')
	await page.getByRole('button', { name: 'Submit', exact: true }).click()
	await expect(thread.getByText('before the pause', { exact: true })).toBeVisible()
	await saveWorkflows({ page, agentId, workflows: [GATED_WORKFLOW] })
	const path = await agentPath(page, agentId)
	const { body: hook } = await callApi<{ url: string; secret: string }>({
		request: page.request,
		method: 'POST',
		path: `${path}/webhook`,
	})

	await page.goto(`/settings/${agentId}`)
	const status = page.getByRole('group', { name: 'Agent status' })
	await page.getByRole('button', { name: 'More actions' }).click()
	await page.getByRole('menuitem', { name: 'Pause agent' }).click()
	const dialog = page.getByRole('alertdialog').or(page.getByRole('dialog'))
	await expect(dialog).toContainText('Pause Sleeper?')
	await expect(dialog).toContainText('Workflow runs in progress fail at their next agent step.')
	await dialog.getByRole('button', { name: 'Pause' }).click()
	await expect(status).toContainText('This agent is paused')
	await expect(status).toBeFocused()
	await page.goto('/agents')
	await expect(page.getByText('Paused', { exact: true })).toBeVisible()

	// Nothing starts it: not a signed event, a run or a workflow.
	const event = { request, url: hook.url, secret: hook.secret }
	const paused = { error: 'FORBIDDEN', message: 'This agent is paused.' }
	expect(await sendEvent({ ...event, id: 'evt_paused' })).toEqual({ status: 403, body: paused })
	const starts = [
		{ path: `${path}/runs`, data: { prompt: 'hi' } },
		{ path: `${path}/workflow-runs`, data: { workflow: 'gated' } },
	]
	for (const start of starts) {
		const refused = await callApi({ request: page.request, method: 'POST', ...start })
		expect(refused, start.path).toEqual({ status: 403, body: paused })
	}

	// A member is told, and cannot resume it, here or through the API.
	const person = await claimMember()
	const context = await browser.newContext({ baseURL: BASE_URL, viewport: page.viewportSize() })
	await context.addCookies([person.cookie])
	await joinOrg({
		owner: { request: page.request, orgId: owner.orgId },
		request: context.request,
		who: person,
	})
	const theirs = await context.newPage()
	await theirs.goto(`/chat/${agentId}`)
	await expect(theirs.getByText('This agent is paused')).toBeVisible()
	await expect(theirs.getByRole('textbox', { name: 'Message' })).toHaveCount(0)
	await expect(theirs.getByRole('button', { name: 'Resume' })).toHaveCount(0)
	const resume = { method: 'PUT', data: { paused: false } } as const
	const asMember = await callApi({ request: context.request, path: `${path}/paused`, ...resume })
	expect(asMember.status).toBe(403)
	const fromOwnOrg = `/api/v1/orgs/${person.orgId}/agents/${agentId}/paused`
	const asStranger = await callApi({ request: context.request, path: fromOwnOrg, ...resume })
	expect(asStranger.status).toBe(404)
	await context.close()

	await page.goto(`/chat/${agentId}`)
	await expect(page.getByText('This agent is paused')).toBeVisible()
	await page.getByRole('button', { name: 'Resume' }).click()
	await expect(thread.getByText('before the pause', { exact: true })).toBeVisible()
	await expect(thread.getByText('evt_paused')).toHaveCount(0)
	expect((await sendEvent({ ...event, id: 'evt_resumed' })).status).toBe(202)
	await expect(thread.getByText('evt_resumed').first()).toBeVisible()
})
