import AxeBuilder from '@axe-core/playwright'
import type { Page } from '@playwright/test'
import {
	agentPath,
	callApi,
	createAgent,
	expect,
	GATED_WORKFLOW,
	saveWorkflows,
	test,
} from './fixtures'
import { adminMember } from './seed'

// The E2E CI job installs Chromium only, so the iPhone viewport size (same as devices['iPhone 13'])
// is emulated in Chromium.
const VIEWPORTS = [
	{ name: 'desktop', width: 1280, height: 800 },
	{ name: 'iphone', width: 390, height: 844 },
] as const

type AxeViolation = Awaited<ReturnType<AxeBuilder['analyze']>>['violations'][number]

function formatViolation(v: AxeViolation) {
	const nodes = v.nodes
		.slice(0, 4)
		.map((n) => `      ${n.target.join(' ')} — ${n.failureSummary?.split('\n')[0] ?? ''}`)
		.join('\n')
	const more = v.nodes.length > 4 ? `\n      …and ${v.nodes.length - 4} more` : ''
	return `  [${v.impact}/${v.id}] ${v.help} (${v.nodes.length})\n${nodes}${more}`
}

async function scan(page: Page, label: string) {
	const results = await new AxeBuilder({ page })
		.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
		.analyze()
	const blocking = results.violations.filter(
		(v) => v.impact === 'serious' || v.impact === 'critical',
	)
	const moderate = results.violations.filter((v) => v.impact === 'moderate')
	if (moderate.length > 0) {
		console.warn(`A11Y MODERATE ${label}:\n${moderate.map(formatViolation).join('\n')}`)
	}
	expect(
		blocking,
		`${label} has serious/critical accessibility violations:\n${blocking.map(formatViolation).join('\n')}`,
	).toEqual([])
}

test.describe('accessibility', () => {
	test.skip(({ isMobile }) => isMobile, 'runs both desktop and iPhone viewports itself')

	test('public routes have no serious or critical violations', async ({ page }) => {
		for (const vp of VIEWPORTS) {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			for (const [name, path] of [
				['landing', '/'],
				['sign-in', '/sign-in'],
				['sign-in-error', '/sign-in?error=unable_to_get_user_info'],
				['not-found', '/definitely-not-a-page'],
			] as const) {
				await page.goto(path)
				await scan(page, `${name} ${vp.name}`)
			}
		}
	})

	// One test per viewport: 10 networkidle navigations + axe scans per viewport
	// exceeded the 60s test timeout when both viewports shared one test.
	for (const vp of VIEWPORTS) {
		test(`signed-in routes have no serious or critical violations (${vp.name})`, async ({
			page,
			member: _,
		}) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			const agentId = await createAgent(page, 'Assistant', 'Accessibility check')

			await page.goto('/members')
			await page.getByRole('button', { name: 'Create invite link' }).click()
			await expect(page.getByText('Member invite')).toBeVisible()
			const invitationId = await page.evaluate(async () => {
				const res = await fetch('/api/auth/organization/list-invitations')
				if (!res.ok) throw new Error(`list-invitations returned ${res.status}`)
				const list = (await res.json()) as Array<{ id: string; status: string }>
				return list.find((i) => i.status === 'pending')?.id
			})
			expect(typeof invitationId).toBe('string')
			expect(invitationId).toMatch(/^[\w-]+$/)
			// The id the UI just created is the pending one the API reports.
			const pending = await page.evaluate(async () => {
				const res = await fetch('/api/auth/organization/list-invitations')
				const list = (await res.json()) as Array<{ id: string; status: string }>
				return list.filter((i) => i.status === 'pending').map((i) => i.id)
			})
			expect(pending).toContain(invitationId)

			const routes: [string, string][] = [
				['home', '/'],
				['agents', '/agents'],
				['chat', `/chat/${agentId}`],
				['chat-setup', `/chat/${agentId}?setup=1`],
				['settings', `/settings/${agentId}`],
				['members', '/members'],
				['usage', '/usage'],
				['connected-apps', '/connected-apps'],
				['invite', `/invite/${invitationId}`],
				['oauth-consent', '/oauth/consent?client_id=a11y-client&scope=hare:read'],
			]
			for (const [name, path] of routes) {
				await page.goto(path)
				if (name === 'chat') {
					await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible()
				}
				await scan(page, `${name} ${vp.name}`)
			}
		})
	}

	for (const vp of VIEWPORTS) {
		test(`the workflow editor and a waiting run have no serious or critical violations (${vp.name})`, async ({
			page,
			member: _,
		}) => {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			const agentId = await createAgent(page)
			await saveWorkflows({ page, agentId, workflows: [GATED_WORKFLOW] })
			await page.goto(`/settings/${agentId}`)
			await page.getByRole('tab', { name: 'Automations' }).click()
			await page.getByRole('button', { name: 'Advanced options for send' }).click()
			await expect(page.getByRole('switch', { name: 'Only run on a condition' })).toBeVisible()
			await scan(page, `workflow editor ${vp.name}`)

			await page.goto(`/workflows/${agentId}`)
			await page.getByLabel('Input', { exact: true }).fill('the news')
			await page.getByRole('button', { name: 'Run', exact: true }).click()
			await expect(page.getByRole('region', { name: 'Approval approve' })).toBeVisible()
			await scan(page, `workflow run ${vp.name}`)
		})
	}

	test('a paused agent and a member menu have no serious or critical violations', async ({
		page,
		member,
	}) => {
		const agentId = await createAgent(page)
		const paused = await callApi({
			request: page.request,
			method: 'PUT',
			path: `${await agentPath(page, agentId)}/paused`,
			data: { paused: true },
		})
		expect(paused.status).toBe(200)
		await page.goto(`/chat/${agentId}`)
		await expect(page.getByText('This agent is paused')).toBeVisible()
		await scan(page, 'paused chat')
		await page.goto(`/settings/${agentId}`)
		await expect(page.getByText('This agent is paused')).toBeVisible()
		await scan(page, 'paused settings')
		await page.goto('/members')
		await page.getByRole('button', { name: `Actions for ${member.user.name}` }).click()
		await expect(page.getByRole('menuitem', { name: 'Leave organization' })).toBeVisible()
		await scan(page, 'member menu')
	})

	test('admin route has no serious or critical violations', async ({ page, context }) => {
		const admin = await adminMember()
		await context.addCookies([admin.cookie])
		for (const vp of VIEWPORTS) {
			await page.setViewportSize({ width: vp.width, height: vp.height })
			await page.goto('/admin')
			await scan(page, `admin ${vp.name}`)
		}
	})
})
