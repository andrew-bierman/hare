import { expect, test } from './fixtures'

const ACCOUNT_ID = '0123456789abcdef0123456789abcdef'

test('a Cloudflare AI Gateway is added by its IDs, and any of its models can be picked or typed', async ({
	page,
	member: _,
}) => {
	// The gateway itself is outside: its answers are stubbed, and everything else is real.
	await page.route('**/provider-keys/cfgateway/check', (route) =>
		route.fulfill({ json: { ok: true } }),
	)
	await page.route('**/provider-keys/cfgateway/models', (route) =>
		route.fulfill({
			json: {
				models: [{ id: 'cfgateway/groq/listed-model', label: 'groq/listed-model' }],
				detail: null,
			},
		}),
	)
	await page.goto('/provider-keys')
	const card = page.locator('[data-byok-keys]')
	await card.getByRole('radio', { name: 'Cloudflare AI Gateway' }).click()
	await card.getByRole('button', { name: 'Test connection' }).click()
	await expect(card.getByText('Enter your Cloudflare account ID.')).toBeVisible()
	await card.getByLabel('Account ID').fill(ACCOUNT_ID)
	await card.getByLabel('Gateway ID').fill('my-gateway')
	await card.getByLabel('Gateway token').fill('cf-gateway-token-1234')
	await card.getByRole('button', { name: 'Test connection' }).click()
	await expect(card.getByText('cfgateway is connected but not saved yet.')).toBeVisible()
	await card.getByRole('button', { name: 'Add key' }).click()
	const saved = card.locator('[data-byok-key=cfgateway]')
	await expect(saved).toContainText('Cloudflare AI Gateway: my-gateway')
	await expect(saved).toContainText('••••1234')

	await page.goto('/agents')
	await page.getByRole('button', { name: 'New agent' }).first().click()
	const dialog = page.getByRole('dialog').first()
	await dialog.getByRole('button', { name: 'Advanced' }).click()
	const picker = dialog.getByRole('combobox')
	await picker.click()
	const search = page.getByPlaceholder('Search models or type a custom provider/model ID...')
	await expect(page.getByText('These are suggestions.')).toBeVisible()
	await search.fill('listed-model')
	await page.getByRole('option', { name: 'groq/listed-model' }).click()
	await expect(picker).toHaveText('cfgateway/groq/listed-model')

	// A model nobody listed, typed without the gateway's name, is offered on the gateway.
	await picker.click()
	await search.fill('mistral/unlisted-model')
	await page.getByRole('option', { name: /^cfgateway\/mistral\/unlisted-model/ }).click()
	await expect(picker).toHaveText('cfgateway/mistral/unlisted-model')
	await dialog.getByLabel('Name').fill('Gateway agent')
	await dialog.getByRole('button', { name: 'Create agent' }).click()
	await page.waitForURL(/\/chat\/agent_/)
})
