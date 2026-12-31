import { mkdirSync, writeFileSync } from 'node:fs'
import type { Page, TestInfo } from '@playwright/test'
import { createAgent, expect, scrollUntilVisible, test } from './fixtures'
import { adminMember } from './seed'

// Fleet before/after screenshot harness. Takes a shot for each surface even if an optional assertion
// fails, and records every console warning/error so the before and after runs can be compared.
const SHOTS_DIR = process.env.SHOTS_DIR ?? ''

test.use({ allowConsoleErrors: true })

// Claim a signed-in member (sets its session cookie) before every independent test.
test.beforeEach(async ({ member }) => {
	void member
})

type ConsoleEvent = { type: string; text: string }

function trackConsole(page: Page) {
	const events: ConsoleEvent[] = []
	page.on('console', (msg) => {
		const type = msg.type()
		if (type === 'error' || type === 'warning') events.push({ type, text: msg.text() })
	})
	page.on('pageerror', (error) => events.push({ type: 'pageerror', text: error.message }))
	return events
}

async function runShot(
	testInfo: TestInfo,
	page: Page,
	options: { pr: string; surface: string },
	fn: (optional: (label: string, action: () => Promise<void>) => Promise<void>) => Promise<void>,
) {
	if (!SHOTS_DIR) throw new Error('SHOTS_DIR must be set')
	mkdirSync(SHOTS_DIR, { recursive: true })
	const name = `${options.pr}-${options.surface}-${testInfo.project.name}`
	const path = `${SHOTS_DIR}/${name}.png`
	const events = trackConsole(page)
	const notes: string[] = []
	const optional = async (label: string, action: () => Promise<void>) => {
		try {
			await action()
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error)
			notes.push(`${label}: ${message}`)
			console.log(`[shots-optional-fail] ${name} ${label}: ${message.split('\n')[0]}`)
		}
	}
	let failure: unknown
	try {
		await fn(optional)
	} catch (error) {
		failure = error
		console.error(`[shots-error] ${name}:`, error)
	}
	try {
		await page.screenshot({ path, animations: 'disabled' })
	} catch (error) {
		console.error(`[shots-screenshot-error] ${name}:`, error)
		if (!failure) failure = error
	}
	try {
		writeFileSync(
			`${SHOTS_DIR}/${name}.console.json`,
			JSON.stringify(
				{ pr: options.pr, surface: options.surface, project: testInfo.project.name, events, notes },
				null,
				2,
			),
		)
	} catch (error) {
		console.error(`[shots-console-write-error] ${name}:`, error)
	}
	if (failure) throw failure
}

test('context meter', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1144', surface: 'context-meter' }, async (optional) => {
		await createAgent(page, 'Assistant', 'Meter')
		const trigger = page
			.locator('button:has(svg[aria-label="Model context usage"])')
			.first()
		await expect(trigger).toBeVisible({ timeout: 30_000 })
		await optional('send a message to get real context usage', async () => {
			await expect(page.getByText('Connected', { exact: true })).toBeVisible({
				timeout: 15_000,
			})
			const box = page.getByRole('textbox', { name: 'Message' })
			await box.fill('hi')
			await box.press('Enter')
			await expect(page.getByText('Hello from Hare.').first()).toBeVisible({
				timeout: 30_000,
			})
		})
		await optional('open context hover card', async () => {
			await trigger.hover()
			await expect(page.getByText('Last turn cost')).toBeVisible({ timeout: 5_000 })
		})
		await optional('after: remaining/compaction headroom shown', async () => {
			await expect(page.getByText(/left\b/i).first()).toBeVisible({ timeout: 2_000 })
		})
	})
})

test('admin dialog', async ({ page, context }, testInfo) => {
	await runShot(testInfo, page, { pr: '1144', surface: 'admin-dialog' }, async (optional) => {
		const admin = await adminMember()
		await context.addCookies([admin.cookie])
		await page.goto('/admin')
		const caps = page.getByRole('button', { name: 'Caps', exact: true }).first()
		await expect(caps).toBeVisible({ timeout: 30_000 })
		await caps.click()
		const dialog = page.getByRole('dialog', { name: /Caps & markup/ })
		await expect(dialog).toBeVisible({ timeout: 10_000 })
		await optional('after: markup presets and live effective rate', async () => {
			await expect(dialog.getByText(/Effective rate:/)).toBeVisible({ timeout: 2_000 })
		})
	})
})

test('model sampling', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1146', surface: 'model-sampling' }, async (optional) => {
		const agentId = await createAgent(page, 'Assistant', 'Modeler')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'General' }).click()
		const header = page.getByRole('button', { name: /Advanced model settings/ })
		await header.click()
		const sampling = page.getByText('Sampling', { exact: true }).first()
		await expect(sampling).toBeVisible({ timeout: 10_000 })
		await optional('apply Balanced sampling preset (after)', async () => {
			const balanced = page.getByRole('button', { name: 'Balanced', exact: true })
			await expect(balanced).toBeVisible({ timeout: 2_000 })
			await balanced.scrollIntoViewIfNeeded()
			await balanced.click()
		})
		const presets = page.getByRole('group', { name: 'Sampling presets' })
		if ((await presets.count()) > 0) await presets.scrollIntoViewIfNeeded()
		else await sampling.scrollIntoViewIfNeeded()
		await optional('after: sampling presets group visible', async () => {
			await expect(presets).toBeVisible({ timeout: 2_000 })
		})
		await optional('after: modeled preset shows customized count', async () => {
			await expect(page.getByText(/customized/).first()).toBeVisible({ timeout: 2_000 })
		})
	})
})

test('voice', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1146', surface: 'voice' }, async (optional) => {
		const agentId = await createAgent(page, 'Assistant', 'Speaker')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Voice' }).click()
		const add = page.getByRole('button', { name: 'Add key term' })
		await add.scrollIntoViewIfNeeded()
		await add.click()
		await page.getByLabel('Key term 1', { exact: true }).fill('Nova-3')
		await add.click()
		await page.getByLabel('Key term 2', { exact: true }).fill('Hare')
		const label = page.getByText('Key terms', { exact: true }).first()
		await label.scrollIntoViewIfNeeded()
		await page.mouse.wheel(0, -80)
		await optional('after: key term count and Clear all', async () => {
			await expect(page.getByText(/2 \/ \d+/).first()).toBeVisible({ timeout: 2_000 })
			await expect(page.getByRole('button', { name: 'Clear all' })).toBeVisible({
				timeout: 2_000,
			})
		})
	})
})

test('agent memory', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1147', surface: 'agent-memory' }, async (optional) => {
		const agentId = await createAgent(page, 'Assistant', 'Rememberer')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Capabilities' }).click()
		const memoryBox = page.getByRole('textbox', { name: 'Memory' })
		await expect(memoryBox).toBeVisible({ timeout: 30_000 })
		await memoryBox.fill('Prefers concise answers.\nLikes bullet lists.')
		const save = page.getByRole('button', { name: 'Save memory' })
		await save.scrollIntoViewIfNeeded()
		await page.mouse.wheel(0, -120)
		await optional('after: Edit/Preview toggle, word count and Download', async () => {
			await expect(page.getByRole('group', { name: 'Memory editor view' })).toBeVisible({
				timeout: 2_000,
			})
			await expect(page.getByRole('button', { name: 'Download' })).toBeVisible({
				timeout: 2_000,
			})
			await expect(page.getByText(/6 words/).first()).toBeVisible({ timeout: 2_000 })
		})
	})
})

test('webhooks', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1147', surface: 'webhooks' }, async (optional) => {
		const agentId = await createAgent(page, 'Assistant', 'Hooked')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Automations' }).click()
		const create = page.getByRole('button', { name: 'Create endpoint' })
		await expect(create).toBeVisible({ timeout: 30_000 })
		await scrollUntilVisible(page, create)
		await create.click()
		await page.getByLabel('Signing secret', { exact: true }).waitFor({ state: 'visible' })
		await optional('dismiss the one-time secret alert', async () => {
			await page.getByRole('button', { name: "I've saved it" }).click()
		})
		const testRequest = page.getByRole('button', { name: /Test signed request/ })
		await testRequest.scrollIntoViewIfNeeded()
		await testRequest.click()
		const presets = page.getByRole('group', { name: 'Sample webhook payload presets' })
		await optional('choose Support ticket preset (after)', async () => {
			await expect(presets).toBeVisible({ timeout: 2_000 })
			await page.getByRole('button', { name: 'Support ticket' }).click()
		})
		const tester = page.locator('[data-webhook-curl-tester]')
		if ((await tester.count()) > 0) await tester.scrollIntoViewIfNeeded()
		else {
			const pre = page.locator('pre').filter({ hasText: 'webhook-signature' }).last()
			await pre.scrollIntoViewIfNeeded()
		}
		await optional('after: presets and standard headers visible', async () => {
			await expect(presets).toBeVisible({ timeout: 2_000 })
			await expect(page.getByText('webhook-signature').first()).toBeVisible({ timeout: 2_000 })
		})
	})
})

test('workflow step card', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1147', surface: 'workflow-step-card' }, async (optional) => {
		const agentId = await createAgent(page, 'Assistant', 'Flow')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Automations' }).click()
		await page.getByRole('button', { name: 'Add workflow' }).click()
		await page.getByRole('menuitem', { name: 'Draft, approve, send' }).click()
		const draft = page.getByRole('group', { name: 'Step draft', exact: true })
		await expect(draft).toBeVisible({ timeout: 10_000 })
		await draft.getByLabel('Prompt').scrollIntoViewIfNeeded()
		await page.mouse.wheel(0, -160)
		await optional('after: step number and clickable template chip', async () => {
			await expect(draft.getByText('#1', { exact: true })).toBeVisible({ timeout: 2_000 })
			await expect(draft.locator('[data-workflow-template-hint]')).toBeVisible({
				timeout: 2_000,
			})
		})
	})
})

test('memory menu', async ({ page }, testInfo) => {
	await runShot(testInfo, page, { pr: '1147', surface: 'memory-menu' }, async (optional) => {
		const agentId = await createAgent(page, 'Assistant', 'Menu')
		await page.goto(`/settings/${agentId}`)
		await page.getByRole('tab', { name: 'Capabilities' }).click()
		const memoryBox = page.getByRole('textbox', { name: 'Memory' })
		await expect(memoryBox).toBeVisible({ timeout: 30_000 })
		await memoryBox.fill('Prefers concise answers.\nLikes bullet lists.')
		await page.getByRole('button', { name: 'Save memory' }).scrollIntoViewIfNeeded()
		await page.mouse.wheel(0, -120)
		await optional('after: open the more-actions menu', async () => {
			await page.getByRole('button', { name: 'More memory actions' }).click({ timeout: 2_000 })
		})
	})
})

test('grant dialog', async ({ page, context }, testInfo) => {
	await runShot(testInfo, page, { pr: '1144', surface: 'grant-dialog' }, async () => {
		const admin = await adminMember()
		await context.addCookies([admin.cookie])
		await page.goto('/admin')
		const grant = page.getByRole('button', { name: 'Grant', exact: true }).first()
		await expect(grant).toBeVisible({ timeout: 30_000 })
		await grant.click()
		await expect(page.getByRole('dialog')).toBeVisible({ timeout: 10_000 })
	})
})
