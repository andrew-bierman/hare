import { signStandardWebhook, WEBHOOK_HEADERS } from '@hare/kit'
import type { APIRequestContext, Page } from '@playwright/test'
import { createAgent, expect, scrollUntilVisible, test } from './fixtures'

/** What the stub model answers by default (apps/hare-agents/test/stub.ts). */
const REPLY = 'Hello from Hare.'

const openAutomations = async (page: Page, agentId: string) => {
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Automations' }).click()
}

const thread = (page: Page) => page.getByRole('log')

const triggers = (page: Page) =>
	page.getByRole('region', { name: 'Schedules and webhooks', exact: true })

/** The endpoint's "Last delivery" status, as saved now. */
async function expectLastDelivery(options: { page: Page; agentId: string; status: string }) {
	const { page, agentId, status } = options
	await openAutomations(page, agentId)
	await expect(page.getByText(status, { exact: true })).toBeVisible()
}

/** Signs an event as a sender would, with the secret the page showed, and posts it with no session. */
async function sendEvent(options: {
	request: APIRequestContext
	url: string
	secret: string
	id: string
}) {
	const { request, url, secret, id } = options
	const timestamp = Math.floor(Date.now() / 1_000)
	const body = JSON.stringify({ event: 'ping', id })
	const res = await request.post(url, {
		data: body,
		headers: {
			'content-type': 'application/json',
			[WEBHOOK_HEADERS.id]: id,
			[WEBHOOK_HEADERS.timestamp]: String(timestamp),
			[WEBHOOK_HEADERS.signature]: await signStandardWebhook({ secret, id, timestamp, body }),
		},
	})
	return { status: res.status(), body: await res.json() }
}

async function createEndpoint(page: Page) {
	const create = page.getByRole('button', { name: 'Create endpoint' })
	await scrollUntilVisible(page, create)
	await create.click()
	const secret = await page.getByLabel('Signing secret', { exact: true }).inputValue()
	expect(secret).toMatch(/^whsec_/)
	const url = await page.getByLabel('Endpoint URL', { exact: true }).inputValue()
	return { secret, url }
}

test('a signed webhook wakes the agent, and Home lists its run', async ({
	page,
	request,
	member: _,
}) => {
	const agentId = await createAgent(page, 'Assistant', 'Hooked')
	await openAutomations(page, agentId)
	const { secret, url } = await createEndpoint(page)
	await expect(page.getByText('No deliveries yet')).toBeVisible()

	const sent = await sendEvent({ request, url, secret, id: 'evt_first' })
	expect(sent).toEqual({ status: 202, body: { ok: true, status: 'queued' } })

	await expectLastDelivery({ page, agentId, status: 'Accepted' })
	await page.goto(`/chat/${agentId}`)
	await expect(thread(page).getByText('evt_first').first()).toBeVisible()
	await expect(thread(page).getByText(REPLY, { exact: true })).toBeVisible()

	await page.goto('/')
	await expect(triggers(page)).toContainText('Webhook · Last delivery accepted')
	await expect(triggers(page).getByText('1 run', { exact: true })).toBeVisible()
})

test('a webhook refuses a forged signature and starts one run for a repeated event', async ({
	page,
	request,
	member: _,
}) => {
	const agentId = await createAgent(page, 'Assistant', 'Guarded')
	await openAutomations(page, agentId)
	const { secret, url } = await createEndpoint(page)

	const forged = `whsec_${Buffer.from('not the key the page showed').toString('base64')}`
	expect((await sendEvent({ request, url, secret: forged, id: 'evt_forged' })).status).toBe(401)
	await expectLastDelivery({ page, agentId, status: 'Rejected' })

	expect((await sendEvent({ request, url, secret, id: 'evt_once' })).status).toBe(202)
	expect(await sendEvent({ request, url, secret, id: 'evt_once' })).toEqual({
		status: 200,
		body: { ok: true, status: 'duplicate' },
	})
	await page.goto(`/chat/${agentId}`)
	await expect(thread(page).getByText(REPLY, { exact: true })).toHaveCount(1)
	await expect(thread(page).getByText('evt_forged')).toHaveCount(0)
	await page.goto('/')
	await expect(triggers(page)).toContainText('Last delivery was a duplicate')
	await expect(triggers(page).getByText('1 run', { exact: true })).toBeVisible()
})

test('rotating the webhook secret retires the old one', async ({ page, request, member: _ }) => {
	const agentId = await createAgent(page, 'Assistant', 'Rotated')
	await openAutomations(page, agentId)
	const { secret, url } = await createEndpoint(page)
	expect((await sendEvent({ request, url, secret, id: 'evt_before' })).status).toBe(202)

	const rotate = page.getByRole('button', { name: 'Rotate secret' })
	await scrollUntilVisible(page, rotate)
	await rotate.click()
	await page.getByRole('dialog').getByRole('button', { name: 'Rotate secret' }).click()
	const shown = page.getByLabel('Signing secret', { exact: true })
	await expect(shown).not.toHaveValue(secret)
	const next = await shown.inputValue()
	expect((await sendEvent({ request, url, secret, id: 'evt_old_secret' })).status).toBe(401)
	expect((await sendEvent({ request, url, secret: next, id: 'evt_new_secret' })).status).toBe(202)
	await expectLastDelivery({ page, agentId, status: 'Accepted' })
})

test('a one-minute schedule fires by itself, and Home lists its run', async ({
	page,
	member: _,
	isMobile,
}) => {
	test.skip(isMobile, 'waits a real minute; the desktop project covers it')
	test.setTimeout(150_000)
	const agentId = await createAgent(page, 'Assistant', 'Timed')
	await openAutomations(page, agentId)
	await page
		.getByRole('button', { name: /^Advanced/ })
		.first()
		.click()
	await page.getByLabel('Minimum interval (minutes)').fill('1')
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	// The form starts afresh on the saved version, dropping what was typed into the old one.
	await expect(page.getByText('Version 2', { exact: true })).toBeVisible()
	await page.getByRole('tab', { name: 'Automations' }).click()

	await page.locator('#schedule-name').fill('Every minute')
	await page.getByLabel('Prompt', { exact: true }).fill('say hi on time')
	await page.getByLabel('Schedule', { exact: true }).fill('every 1 minute')
	await page.getByRole('button', { name: 'Add schedule' }).click()
	await expect(page.getByText('Schedule created')).toBeVisible()

	await page.goto(`/chat/${agentId}`)
	await expect(thread(page).getByText('say hi on time').first()).toBeVisible({
		timeout: 100_000,
	})
	await expect(thread(page).getByText(REPLY, { exact: true }).first()).toBeVisible()

	await page.goto('/')
	await expect(triggers(page)).toContainText('Schedule')
	await expect(triggers(page).getByText(/^\d+ runs?$/)).toBeVisible()

	// Left on, it would keep firing for as long as the server runs.
	await openAutomations(page, agentId)
	await page.getByRole('button', { name: 'Delete', exact: true }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
	await expect(page.getByText('No scheduled tasks yet.')).toBeVisible()
})
