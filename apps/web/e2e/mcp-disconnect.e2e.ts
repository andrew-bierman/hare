import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { agentPath, createAgent, expect, saveMcpServer, test } from './fixtures'

test('disconnecting an MCP server shows Disconnected (not failed) and Connect restores it', async ({
	page,
	member: _,
}, testInfo) => {
	const agentId = await createAgent(page, 'Assistant', 'MCP Disconnect Agent')
	await saveMcpServer({
		request: page.request,
		agentPath: await agentPath(page, agentId),
		name: 'docs',
		url: 'https://e2e-mcp.test/mcp',
	})

	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Capabilities' }).click()

	const summary = page.locator('[data-mcp-fleet-summary]')
	const card = page
		.locator('[data-slot="item"]')
		.filter({ hasText: 'docs' })
		.filter({ hasText: 'https://e2e-mcp.test/mcp' })

	await expect(card).toBeVisible()
	await expect(card.getByRole('button', { name: 'Disconnect' })).toBeVisible()
	await expect(summary).toContainText('1/1 connected')

	await card.getByRole('button', { name: 'Disconnect' }).click()

	await expect(card.getByText('Disconnected', { exact: true })).toBeVisible()
	await expect(card.getByRole('button', { name: 'Connect', exact: true })).toBeVisible()
	await expect(summary).not.toContainText(/failed/i)

	if (process.env.MCP_SHOTS_DIR) {
		await mkdir(process.env.MCP_SHOTS_DIR, { recursive: true })
		if (testInfo.project.name === 'phone') {
			await page.setViewportSize({ width: 390, height: 844 })
		}
		await card.scrollIntoViewIfNeeded()
		await card.screenshot({
			path: path.join(process.env.MCP_SHOTS_DIR, `mcp-disconnected-${testInfo.project.name}.png`),
		})
	}

	await card.getByRole('button', { name: 'Connect', exact: true }).click()
	await expect(card.getByRole('button', { name: 'Disconnect' })).toBeVisible()
	await expect(summary).toContainText('1/1 connected')

	// Uploaded file Delete button announces the file name.
	await page.getByLabel('Upload file to agent workspace').setInputFiles({
		name: 'notes.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('hello world'),
	})
	await expect(page.getByRole('button', { name: 'Delete notes.txt' })).toBeVisible()
})
