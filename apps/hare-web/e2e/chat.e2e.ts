import type { Page } from '@playwright/test'
import { createAgent, expect, scrollUntilVisible, test } from './fixtures'

// hare-agents' test Worker answers with stub models (apps/hare-agents/test/stub.ts): "Hello from Hare."
// by default, and 30 words at 50 ms each for a message containing "slowly".
const REPLY = 'Hello from Hare.'

async function send(page: Page, text: string) {
	const box = page.getByRole('textbox', { name: 'Message' })
	await box.fill(text)
	await box.press('Enter')
}

test('send, stream a reply, see its cost, and retry it', async ({ page, member: _ }) => {
	await createAgent(page)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	await send(page, 'hi there')
	await expect(page.getByText('hi there')).toBeVisible()
	await expect(page.getByText(REPLY)).toBeVisible()
	// The turn's charge and answering model show under the newest reply.
	await expect(page.getByTitle('Charged for this turn')).toHaveText(/\$/)

	await page.getByRole('button', { name: 'Retry' }).click()
	await expect(page.getByText(REPLY)).toHaveCount(1)
	await expect(page.getByTitle('Charged for this turn')).toBeVisible()
})

test('stop a reply mid-stream, and queue a message behind one', async ({ page, member: _ }) => {
	await createAgent(page)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()

	await send(page, 'answer slowly')
	const stop = page.getByRole('button', { name: /Stop/ })
	await expect(stop).toBeVisible()
	// Esc stops the reply (the button does too; a toast can sit over it on a phone).
	await page.getByRole('textbox', { name: 'Message' }).press('Escape')
	await expect(stop).toBeHidden()
	// The stub's reply lasts 1.5 s, too short to assert where it stopped on a slow runner; the reply
	// ends without an error and the thread takes the next messages.
	await expect(page.getByText('could not answer')).toBeHidden()

	await send(page, 'slowly again')
	await send(page, 'and then this')
	// Both may queue when the stopped reply is still winding down on a slow runner.
	const queued = page.getByText('Queued', { exact: true })
	await expect(queued.first()).toBeVisible()
	await expect(page.getByText(REPLY)).toBeVisible()
	await expect(queued).toHaveCount(0)
})

test('a long thread scrolls back to its first message and down to its last', async ({
	page,
	member: _,
}) => {
	await createAgent(page)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	const long = 'lorem ipsum '.repeat(60)
	for (let i = 1; i <= 4; i++) {
		await send(page, `message ${i} ${long}`)
		await expect(page.getByText(REPLY)).toHaveCount(i)
	}
	const log = page.getByRole('log')
	const first = page.getByText('message 1 lorem')
	await expect(first).not.toBeInViewport()
	await scrollUntilVisible(page, first, log, -400)
	await scrollUntilVisible(page, page.getByText(REPLY).last(), log)
	await expect(page.getByRole('textbox', { name: 'Message' })).toBeInViewport()
})
