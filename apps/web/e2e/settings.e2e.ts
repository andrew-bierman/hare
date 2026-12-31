import type { Locator, Page } from '@playwright/test'
import {
	BASE_URL,
	callApi,
	createAgent,
	expect,
	type SavedAgent,
	saveMcpServer,
	scrollUntilVisible,
	test,
	openAgentDetails,
} from './fixtures'

const TABS = ['General', 'Capabilities', 'Voice', 'Automations', 'Advanced']

const saveButton = (page: Page) => page.getByRole('button', { name: 'Save', exact: true })

/** The header of a collapsible settings group. */
const groupHeader = (page: Page, title: string) => page.getByRole('button', { name: title })

const newSecret = () => `e2e-secret-${crypto.randomUUID()}`

const secretControl = (page: Page, server: string) =>
	page.locator(`[data-mcp-header-secret-for="${server}"]`)

/** The control's status for a stored secret: a badge and the public header name, never a value. */
async function expectConfigured(control: Locator, headerName: string) {
	await expect(control.getByText('Configured', { exact: true })).toBeVisible()
	await expect(control.locator('[data-mcp-header-secret-header-name]')).toHaveText(headerName)
	await expect(control.getByLabel('Header name')).toHaveValue(headerName)
	const input = control.getByLabel('Header secret')
	await expect(input).toHaveValue('')
	await expect(input).toHaveAttribute('type', 'password')
	await expect(input).toHaveAttribute('placeholder', 'Enter a new secret to replace it')
	await expect(control.getByRole('button', { name: 'Update secret' })).toBeEnabled()
	await expect(control.getByRole('button', { name: 'Clear secret' })).toBeEnabled()
}

async function expectNotConfigured(control: Locator) {
	await expect(control.getByText('Not configured', { exact: true })).toBeVisible()
	await expect(control.locator('[data-mcp-header-secret-header-name]')).toHaveCount(0)
	await expect(control.getByLabel('Header name')).toHaveValue('')
	await expect(control.getByLabel('Header secret')).toHaveValue('')
	await expect(control.getByRole('button', { name: 'Set secret' })).toBeEnabled()
	await expect(control.getByRole('button', { name: 'Clear secret' })).toHaveCount(0)
}

/** Fails if a secret is anywhere in the page: markup, live field values or web storage. */
async function expectNotInPage(page: Page, secrets: string[]) {
	const places = await page.evaluate(() => ({
		markup: document.documentElement.outerHTML,
		fields: Array.from(
			document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'),
			(el) => el.value,
		).join('\n'),
		localStorage: JSON.stringify({ ...localStorage }),
		sessionStorage: JSON.stringify({ ...sessionStorage }),
	}))
	const leaks = Object.entries(places).filter(([, text]) => secrets.some((s) => text.includes(s)))
	expect(leaks.map(([place]) => place)).toEqual([])
}

/**
 * Records what the page sends and receives, so a test can look for a secret in it. Scripts and styles
 * are left out: they are build output. Event streams never end, so they are listed as unread.
 */
function recordTraffic(page: Page) {
	const sent: { source: string; text: string }[] = []
	const received: { source: string; text: string }[] = []
	const reading = new Map<object, string>()
	const unread: string[] = []

	page.on('request', (request) => {
		sent.push({
			source: `${request.method()} ${new URL(request.url()).pathname}`,
			text: `${request.url()}\n${request.postData() ?? ''}`,
		})
	})
	page.on('response', async (response) => {
		const request = response.request()
		const url = new URL(response.url())
		if (url.origin !== BASE_URL) return
		if (!['document', 'fetch', 'xhr'].includes(request.resourceType())) return
		const source = `${request.method()} ${url.pathname}`
		const headers = response.headers()
		if (headers['content-type']?.includes('text/event-stream')) {
			unread.push(source)
			return
		}
		reading.set(response, source)
		try {
			received.push({ source, text: `${JSON.stringify(headers)}\n${await response.text()}` })
		} catch {
			// A redirect, or a request a reload cut off.
			unread.push(source)
		} finally {
			reading.delete(response)
		}
	})
	page.on('websocket', (socket) => {
		const source = `WS ${new URL(socket.url()).pathname}`
		socket.on('framesent', ({ payload }) => sent.push({ source, text: payload.toString() }))
		socket.on('framereceived', ({ payload }) => received.push({ source, text: payload.toString() }))
	})
	page.on('console', (message) => received.push({ source: 'console', text: message.text() }))

	const sources = (log: typeof sent, secret: string) =>
		log.filter(({ text }) => text.includes(secret)).map(({ source }) => source)
	return {
		unread,
		received,
		sentWith: (secret: string) => sources(sent, secret),
		receivedWith: (secret: string) => sources(received, secret),
		/** Waits until every response seen so far has been read. */
		settled: () => expect.poll(() => [...reading.values()]).toEqual([]),
	}
}

test('every settings tab opens, and a save shows the effective values', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	for (const tab of TABS) {
		await page.getByRole('tab', { name: tab }).click()
		await expect(page.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true')
		await expect(page.getByRole('tabpanel', { name: tab })).toBeVisible()
		// Save stays on screen without scrolling to the form's end.
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeInViewport()
	}

	await page.getByRole('tab', { name: 'General' }).click()
	await page.getByLabel('Name').fill('Renamed')
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await page.getByLabel('Daily spend cap (USD)').fill('2.5')
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await scrollUntilVisible(page, save)
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.reload()
	await expect(page.getByRole('heading', { name: 'Renamed settings' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Renamed settings' })).toHaveText(
		'Renamed settings',
	)
	await expect(page.getByLabel('Name')).toHaveValue('Renamed')
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await expect(page.getByLabel('Daily spend cap (USD)')).toHaveValue('2.5')
})

test('a zero spend cap stops the next turn', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await page.getByLabel('Daily spend cap (USD)').fill('0')
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await scrollUntilVisible(page, save)
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.goto(`/chat/${agentId}`)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	const box = page.getByRole('textbox', { name: 'Message' })
	await box.fill('hi')
	await box.press('Enter')
	await expect(page.getByText('could not answer')).toBeVisible()
	await expect(page.getByText('Hello from Hare.')).toBeHidden()
	await expect(page.getByText("This agent's daily spend cap is reached.")).toBeVisible()
	await expect(page.getByRole('button', { name: 'Details' })).toHaveCount(0)
})

test('voice key terms are added, removed, and saved with the effective count shown', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Voice' }).click()
	const save = page.getByRole('button', { name: 'Save', exact: true })
	await scrollUntilVisible(page, save)
	await expect(
		page.getByText('Effective: no key terms — default speech recognition.'),
	).toBeVisible()

	await page.getByRole('button', { name: 'Add key term' }).click()
	await expect(page.getByText('Key term cannot be empty.')).toBeVisible()
	// Saving is refused and takes you to the empty term.
	await save.click()
	await expect(page.getByLabel('Key term 1', { exact: true })).toBeFocused()
	await expect(page.getByText('1 setting needs fixing')).toBeVisible()
	await page.getByLabel('Key term 1', { exact: true }).fill('Nova-3')
	await page.getByRole('button', { name: 'Add key term' }).click()
	await page.getByLabel('Key term 2', { exact: true }).fill('Hare')
	await expect(page.getByText('Effective: 2 key terms sent to speech recognition.')).toBeVisible()

	await page.getByRole('button', { name: 'Remove key term 2' }).click()
	await expect(page.getByText('Effective: 1 key term sent to speech recognition.')).toBeVisible()
	await save.click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	await page.reload()
	await page.getByRole('tab', { name: 'Voice' }).click()
	await expect(page.getByLabel('Key term 1', { exact: true })).toHaveValue('Nova-3')
	await expect(page.getByText('Effective: 1 key term sent to speech recognition.')).toBeVisible()
})

test('tool approval controls save Off, Ask and Always, and keep the mode of a tool that is off', async ({
	page,
	member,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Capabilities' }).click()
	const tool = (name: string) => page.getByRole('combobox', { name, exact: true })
	const choose = async (name: string, mode: 'Off' | 'Ask' | 'Always') => {
		await tool(name).click()
		await expect(page.getByRole('option')).toHaveText(['Off', 'Ask', 'Always'])
		await page.getByRole('option', { name: mode, exact: true }).click()
		await expect(tool(name)).toHaveText(mode)
	}
	for (const name of ['Web search', 'Web fetch', 'Reminders', 'History search'])
		await expect(tool(name)).toHaveText('Always')
	await expect(tool('Workspace')).toHaveText('Off')
	await expect(tool('Browser')).toHaveText('Off')

	// Ask then Off: the tool is hidden, and Ask stays stored for when it is turned on again.
	await choose('Web search', 'Ask')
	const search = 'Search the web. Each search is charged.'
	await expect(page.getByText(`${search} Ask: waits for approval before running.`)).toBeVisible()
	await choose('Web search', 'Off')
	await expect(page.getByText(`${search} Off: hidden from the model.`)).toBeVisible()
	await choose('Web fetch', 'Ask')
	await choose('Workspace', 'Always')
	await expect(
		page.getByText('Read and write files in a per-thread workspace. Always: runs without asking.'),
	).toBeVisible()

	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Saved version 2')).toBeVisible()

	const saved = await callApi<SavedAgent>({
		request: page.request,
		path: `/api/v1/orgs/${member.orgId}/agents/${agentId}/definition`,
	})
	expect(saved.body.definition.tools).toMatchObject({
		webSearch: false,
		webFetch: true,
		reminders: true,
		historySearch: true,
		workspace: true,
		browser: false,
	})
	expect(saved.body.definition.tools.approval).toEqual({
		webSearch: 'ask',
		webFetch: 'ask',
		reminders: 'always',
		historySearch: 'always',
		workspace: 'always',
		browser: 'ask',
		codeExecution: 'ask',
	})

	await page.reload()
	await page.getByRole('tab', { name: 'Capabilities' }).click()
	await expect(tool('Web search')).toHaveText('Off')
	await expect(tool('Web fetch')).toHaveText('Ask')
	await expect(tool('Reminders')).toHaveText('Always')
	await expect(tool('History search')).toHaveText('Always')
	await expect(tool('Workspace')).toHaveText('Always')
	await expect(tool('Browser')).toHaveText('Off')
})

test('an MCP header secret is set, rotated and cleared without ever being shown again', async ({
	page,
	member,
}) => {
	const agentId = await createAgent(page)
	const agentPath = `/api/v1/orgs/${member.orgId}/agents/${agentId}`
	const secretPath = `${agentPath}/mcp-servers/docs/secret`
	const [first, second] = [newSecret(), newSecret()]
	const traffic = recordTraffic(page)
	const control = secretControl(page, 'docs')
	const feedback = control.locator('[data-mcp-header-secret-feedback="success"]')
	const openCapabilities = () => page.getByRole('tab', { name: 'Capabilities' }).click()
	const status = async () => {
		const { body } = await callApi<{ updatedAt: string }>({
			request: page.request,
			path: secretPath,
		})
		return body
	}

	// The control appears once the server is saved.
	await page.goto(`/settings/${agentId}`)
	await openCapabilities()
	await page.getByLabel('Name', { exact: true }).fill('docs')
	await page.getByLabel('URL', { exact: true }).fill('https://mcp.example.com/mcp')
	await page.getByRole('button', { name: 'Add server' }).click()
	await expect(
		page.getByText('Save this server to configure a static HTTP header secret.'),
	).toBeVisible()
	await expect(control).toHaveCount(0)
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText('Saved version 2')).toBeVisible()
	await page.reload()
	await openCapabilities()
	await expectNotConfigured(control)

	// Set.
	await control.getByLabel('Header name').fill('Authorization')
	await control.getByLabel('Header secret').fill(first)
	await control.getByRole('button', { name: 'Set secret' }).click()
	await expect(feedback).toHaveText('Saved static HTTP header secret for docs (Authorization).')
	await expectConfigured(control, 'Authorization')
	await expectNotInPage(page, [first])
	const afterSet = await status()
	expect(afterSet).toEqual({
		configured: true,
		headerName: 'Authorization',
		updatedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
	})
	await page.reload()
	await openCapabilities()
	await expectConfigured(control, 'Authorization')

	// Rotate, under another header.
	await control.getByLabel('Header name').fill('X-Api-Key')
	await control.getByLabel('Header secret').fill(second)
	await control.getByRole('button', { name: 'Update secret' }).click()
	await expect(feedback).toHaveText('Saved static HTTP header secret for docs (X-Api-Key).')
	await expectConfigured(control, 'X-Api-Key')
	await expectNotInPage(page, [first, second])
	const afterRotate = await status()
	expect(afterRotate).toEqual({
		configured: true,
		headerName: 'X-Api-Key',
		updatedAt: expect.any(String),
	})
	expect(Date.parse(afterRotate.updatedAt)).toBeGreaterThan(Date.parse(afterSet.updatedAt))

	// Nothing else about the agent holds either value, and a secret is not a new version.
	for (const path of [
		secretPath,
		`${agentPath}/definition`,
		`${agentPath}/settings`,
		`${agentPath}/export`,
	]) {
		const { status: code, body } = await callApi({ request: page.request, path })
		expect(code, path).toBe(200)
		const text = JSON.stringify(body)
		expect(text.includes(first) || text.includes(second), `${path} holds a secret`).toBe(false)
	}
	await expect(page.getByText('Version 2', { exact: true })).toBeVisible()

	// Clear asks first: cancelling keeps the secret.
	const confirm = page.getByRole('dialog', { name: 'Clear the secret for docs?' })
	await control.getByRole('button', { name: 'Clear secret' }).click()
	await expect(confirm).toContainText('Requests to this server will no longer send X-Api-Key.')
	await confirm.getByRole('button', { name: 'Cancel' }).click()
	await expect(confirm).toBeHidden()
	await expectConfigured(control, 'X-Api-Key')
	expect(await status()).toEqual(afterRotate)
	await control.getByRole('button', { name: 'Clear secret' }).click()
	await confirm.getByRole('button', { name: 'Clear secret' }).click()
	await expect(feedback).toHaveText('Cleared static HTTP header secret for docs.')
	await expectNotConfigured(control)
	expect(await status()).toEqual({ configured: false, headerName: null, updatedAt: null })
	await page.reload()
	await openCapabilities()
	await expectNotConfigured(control)
	await expectNotInPage(page, [first, second])

	// Each value left the browser once, in its own PUT, and never came back.
	await traffic.settled()
	const answered = traffic.received.map(({ source }) => source)
	expect(answered.filter((source) => source === `PUT ${secretPath}`)).toHaveLength(2)
	expect(answered).toContain(`GET ${secretPath}`)
	expect(answered).toContain(`DELETE ${secretPath}`)
	expect(answered).toContain(`GET /settings/${agentId}`)
	expect(traffic.unread.filter((source) => source.endsWith(secretPath))).toEqual([])
	for (const secret of [first, second]) {
		expect(traffic.sentWith(secret)).toEqual([`PUT ${secretPath}`])
		expect(traffic.receivedWith(secret)).toEqual([])
	}
})

test.describe('MCP header secret refusals', () => {
	// The refused save logs a failed request.
	test.use({ allowConsoleErrors: true })

	test('a refused MCP header secret is dropped and never echoed', async ({ page, member }) => {
		const agentId = await createAgent(page)
		const agentPath = `/api/v1/orgs/${member.orgId}/agents/${agentId}`
		const secretPath = `${agentPath}/mcp-servers/docs/secret`
		await saveMcpServer({ request: page.request, agentPath, name: 'docs' })
		const secret = newSecret()
		let puts = 0
		// A server that quotes the value back is the worst case the control has to redact.
		await page.route(`**${secretPath}`, async (route) => {
			if (route.request().method() !== 'PUT') return route.continue()
			puts++
			await route.fulfill({
				status: 400,
				json: { error: 'BAD_REQUEST', message: `Rejected ${secret}.` },
			})
		})
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Capabilities' }).click()
		const control = secretControl(page, 'docs')

		await control.getByLabel('Header name').fill('Bad Header')
		await control.getByLabel('Header secret').fill(secret)
		await control.getByRole('button', { name: 'Set secret' }).click()
		await expect(control.getByRole('alert')).toContainText('Use HTTP header name characters only')
		await expect(control.getByRole('alert')).not.toContainText(secret)
		expect(puts).toBe(0)

		await control.getByLabel('Header name').fill('Authorization')
		await control.getByRole('button', { name: 'Set secret' }).click()
		await expect(control.locator('[data-mcp-header-secret-feedback="error"]')).toHaveText(
			'Rejected [redacted].',
		)
		expect(puts).toBe(1)
		await expect(control.getByLabel('Header secret')).toHaveValue('')
		await expect(control.getByText('Not configured', { exact: true })).toBeVisible()
		await expectNotInPage(page, [secret])
	})
})

test('an existing agent opens as a full chat, and its setup opens in a sheet', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/chat/${agentId}`)
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
	await expect(page.getByRole('group', { name: 'Agent' })).toBeHidden()

	await openAgentDetails(page)
	const sheet = page.getByRole('dialog')
	await expect(sheet.getByRole('group', { name: 'Agent' }).getByLabel('Name')).toBeVisible()
	// Closing the sheet returns to the chat, which stays usable.
	await page.keyboard.press('Escape')
	await expect(sheet).toBeHidden()
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
})

test('what people change most comes first, and advanced groups start closed', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	const name = page.getByLabel('Name', { exact: true })
	const instructions = page.getByLabel('Standing instructions')
	await expect(name).toBeVisible()
	await expect(instructions).toBeVisible()
	// The model and its knobs are out of the way until asked for.
	await expect(page.getByLabel('Chat model')).toBeHidden()

	await page.getByRole('tab', { name: 'Advanced' }).click()
	const header = groupHeader(page, 'Advanced model settings')
	let previous = 0
	for (const control of [page.getByLabel('Chat model'), header]) {
		await expect(control).toBeVisible()
		const y = (await control.boundingBox())?.y ?? 0
		expect(y).toBeGreaterThan(previous)
		previous = y
	}

	for (const tab of TABS.filter((label) => label !== 'General')) {
		await page.getByRole('tab', { name: tab }).click()
		const headers = page.locator('[data-advanced-group] > button')
		await expect(headers.first()).toBeVisible()
		for (const group of await headers.all())
			await expect(group).toHaveAttribute('aria-expanded', 'false')
	}

	await page.getByRole('tab', { name: 'Advanced' }).click()
	const timeout = page.getByLabel('Request timeout (seconds)')
	await expect(timeout).toBeHidden()
	await header.focus()
	await page.keyboard.press('Enter')
	await expect(header).toHaveAttribute('aria-expanded', 'true')
	await expect(timeout).toBeVisible()
	await page.keyboard.press('Enter')
	await expect(timeout).toBeHidden()
})

test('a failed save opens the closed group on another tab and focuses the field, then the fix is saved', async ({
	page,
	member,
}) => {
	const agentId = await createAgent(page)
	await page.goto(`/settings/${agentId}`)
	const header = groupHeader(page, 'Advanced model settings')
	const temperature = page.getByLabel('Temperature')
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await header.click()
	await temperature.fill('9')
	await expect(page.getByText('1 setting needs fixing')).toBeVisible()
	await header.click()
	await expect(temperature).toBeHidden()
	await expect(header).toContainText('Needs fixing')

	await page.getByRole('tab', { name: 'Voice' }).click()
	await saveButton(page).click()
	await expect(page.getByRole('tab', { name: 'Advanced' })).toHaveAttribute('aria-selected', 'true')
	await expect(header).toHaveAttribute('aria-expanded', 'true')
	await expect(temperature).toBeFocused()
	await expect(temperature).toHaveAttribute('aria-invalid', 'true')
	await expect(temperature).toBeInViewport({ ratio: 1 })

	await temperature.fill('0.4')
	await expect(page.getByText('1 setting needs fixing')).toBeHidden()
	await saveButton(page).click()
	await expect(page.getByText('Saved version 2')).toBeVisible()
	const saved = await callApi<{ definition: { model: { sampling: { temperature: number } } } }>({
		request: page.request,
		path: `/api/v1/orgs/${member.orgId}/agents/${agentId}/definition`,
	})
	expect(saved.body.definition.model.sampling.temperature).toBe(0.4)

	// Closed again after a reload, with a hint that something inside was changed.
	await page.reload()
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await expect(header).toHaveAttribute('aria-expanded', 'false')
	await expect(header).toContainText('customized')
	await header.click()
	await expect(temperature).toHaveValue('0.4')
})

test('a read-only member can open the advanced groups but not change them', async ({
	page,
	member: _,
}) => {
	await page.route('**/api/v1/**/settings', async (route) => {
		const response = await route.fetch()
		await route.fulfill({ response, json: { ...(await response.json()), canEdit: false } })
	})
	await createAgent(page)
	const isPhone = (page.viewportSize()?.width ?? 800) < 768
	if (isPhone) await page.getByRole('tab', { name: 'Configure' }).click()
	await page.getByRole('link', { name: 'All settings' }).first().click()
	await expect(page.getByText('Only owners and admins can change this agent.')).toBeVisible()
	await page.getByRole('tab', { name: 'Advanced' }).click()
	await groupHeader(page, 'Advanced model settings').click()
	await expect(page.getByLabel('Temperature')).toBeVisible()
	await expect(page.getByLabel('Temperature')).toBeDisabled()
	await expect(saveButton(page)).toBeDisabled()
})

test('the settings header keeps secondary actions in a menu and shows all tabs in one row', async ({
	page,
	member: _,
}) => {
	await page.setViewportSize({ width: 390, height: 844 })
	const agentId = await createAgent(page, 'Assistant', 'Tern')
	await page.goto(`/settings/${agentId}`)

	await expect(page.getByRole('heading', { name: 'Tern settings' })).toBeVisible()
	await expect(page.getByRole('heading', { name: 'Tern settings' })).toHaveText('Tern settings')
	// No horizontal overflow at 390px: the document does not scroll sideways.
	expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
	await expect(page.getByRole('link', { name: 'Chat' })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Export' })).toBeHidden()
	await expect(page.getByRole('button', { name: 'Import agent' })).toBeHidden()

	await page.getByRole('button', { name: 'More actions' }).click()
	await expect(page.getByRole('menuitem', { name: 'Export' })).toBeVisible()
	await page.getByRole('menuitem', { name: 'Import agent' }).click()
	await expect(page.getByRole('dialog', { name: 'Import agent' })).toBeVisible()
	await page.keyboard.press('Escape')

	const rowTops = new Set<number>()
	for (const tab of TABS) {
		const tabEl = page.getByRole('tab', { name: tab })
		await expect(tabEl).toBeInViewport({ ratio: 1 })
		const box = await tabEl.boundingBox()
		expect(box).not.toBeNull()
		rowTops.add(Math.round(box!.y))
		expect(box!.x).toBeGreaterThanOrEqual(0)
		expect(box!.x + box!.width).toBeLessThanOrEqual(390)
	}
	expect(rowTops.size).toBe(1)
})

test.describe('settings error resilience', () => {
	test.use({ allowConsoleErrors: true })

	test('unknown agent settings route shows graceful error component instead of generic hard error', async ({
		page,
		member: _,
	}) => {
		const response = await page.goto('/settings/agent_does_not_exist')
		expect(response?.status()).toBe(404)
		await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible()
		await expect(page.getByText('Could not open agent settings')).toBeVisible()
		await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible()
		await expect(page.getByRole('link', { name: 'Back to agents' })).toBeVisible()
	})

	test('connect-token failure in Automations or Capabilities stays inline without crashing settings', async ({
		page,
		member: _,
	}) => {
		const agentId = await createAgent(page)
		await page.route(`**/api/v1/**/agents/${agentId}/connect-token`, (route) =>
			route.fulfill({
				status: 429,
				contentType: 'application/json',
				body: JSON.stringify({ error: 'TOO_MANY_REQUESTS', message: 'Rate limit exceeded' }),
			}),
		)

		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Automations' }).click()
		await expect(page.getByText('Could not load scheduled tasks')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()

		await page.getByRole('tab', { name: 'Capabilities' }).click()
		await expect(page.getByText('Could not load memory')).toBeVisible({ timeout: 20_000 })
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
	})

	test('navigating to All settings does not log out or hard-error when /api/v1/admin/me or /api/auth/get-session fails transiently', async ({
		page,
		member: _,
	}) => {
		const agentId = await createAgent(page)
		await page.goto(`/chat/${agentId}`)
		await page.route('**/api/v1/admin/me', (route) =>
			route.fulfill({
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({ error: 'INTERNAL_SERVER_ERROR', message: 'Transient error' }),
			}),
		)
		await page.route('**/api/auth/get-session', (route) =>
			route.fulfill({
				status: 429,
				contentType: 'application/json',
				body: JSON.stringify({ message: 'Rate limit exceeded' }),
			}),
		)

		await openAgentDetails(page)
		await page.getByRole('link', { name: 'All settings' }).first().click()
		await expect(page).toHaveURL(new RegExp(`/settings/${agentId}$`))
		await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
	})
})
