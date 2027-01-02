import { signStandardWebhook, WEBHOOK_HEADERS } from '@hare/kit'
import {
	type APIRequestContext,
	test as base,
	expect,
	type Locator,
	type Page,
} from '@playwright/test'
import { claimMember, type Member } from './seed'

export { expect }

/** The dev server's origin (playwright.config.ts). */
export const BASE_URL = 'http://localhost:5173'

const CONSOLE_ERROR_PATTERNS = [
	/hydration/i,
	/did not match/i,
	/Warning:/,
	/Failed to load resource/i,
	/unique "key" prop/i,
	/Each child in a list should have a unique/i,
]

export const test = base.extend<{ member: Member; allowConsoleErrors: boolean }>({
	allowConsoleErrors: [false, { option: true }],
	// Navigations wait for the network to settle and for hydration: a click before it does nothing.
	// Also fails the test on uncaught page errors, hydration mismatches, or React warnings.
	page: async ({ page, allowConsoleErrors }, use) => {
		const problems: string[] = []
		const onPageError = (error: Error) => {
			problems.push(`pageerror: ${error.message}`)
		}
		const onConsole = (msg: { type: () => string; text: () => string }) => {
			const type = msg.type()
			if (type !== 'error' && type !== 'warning') return
			const text = msg.text()
			if (CONSOLE_ERROR_PATTERNS.some((re) => re.test(text))) {
				// Ignore optional 404 assets (e.g. favicon) unless they are JS/CSS/API failures.
				if (/Failed to load resource: the server responded with a status of 404/i.test(text)) {
					return
				}
				problems.push(`console.${type}: ${text}`)
			}
		}
		page.on('pageerror', onPageError)
		page.on('console', onConsole)

		const goto = page.goto.bind(page)
		const reload = page.reload.bind(page)
		page.goto = async (url, options) => {
			const response = await goto(url, { waitUntil: 'networkidle', ...options })
			await waitForHydration(page)
			return response
		}
		page.reload = async (options) => {
			const response = await reload({ waitUntil: 'networkidle', ...options })
			await waitForHydration(page)
			return response
		}
		await use(page)

		page.off('pageerror', onPageError)
		page.off('console', onConsole)
		if (!allowConsoleErrors && problems.length > 0) {
			throw new Error(`Console/hydration errors during test:\n- ${problems.join('\n- ')}`)
		}
	},
	// A fresh signed-in member (own org, credit) per test, with the session cookie set.
	member: async ({ context }, use) => {
		const member = await claimMember()
		await context.addCookies([member.cookie])
		await use(member)
	},
})

/**
 * Waits until React has taken over every control the server rendered. A quiet network does not mean
 * that: on a busy machine the page's code can take longer to run than networkidle waits.
 */
async function waitForHydration(page: Page) {
	// React puts a `__reactFiber$…` key on each element it hydrates.
	await page.waitForFunction(
		() =>
			[...document.querySelectorAll('button, input, select, textarea')].every((control) =>
				Object.keys(control).some((key) => key.startsWith('__reactFiber$')),
			),
		undefined,
		{ timeout: 30_000 },
	)
	// The keys appear while React is still rendering; it is idle once that render is on the page.
	await page.evaluate(() => new Promise<void>((resolve) => requestIdleCallback(() => resolve())))
}

/**
 * Calls hare's API with the context's cookies. Sends hare's own Origin, which Playwright leaves out:
 * without it every cookie write is refused as cross-site, whatever the caller's role.
 */
export async function callApi<T = unknown>(options: {
	request: APIRequestContext
	path: string
	method?: 'GET' | 'POST' | 'PUT' | 'DELETE'
	data?: unknown
}) {
	const { request, path, method = 'GET', data } = options
	const res = await request.fetch(path, { method, data, headers: { origin: BASE_URL } })
	return { status: res.status(), body: (await res.json()) as T }
}

export interface SavedAgent {
	agent: { versionNumber: number }
	canEdit: boolean
	definition: {
		description: string
		tools: Record<string, unknown> & { approval: Record<string, string> }
		mcp: { servers: Array<Record<string, unknown>> }
	}
}

/** Saves a version of the agent with one MCP server, without the settings page. */
export async function saveMcpServer(options: {
	request: APIRequestContext
	agentPath: string
	name: string
	url?: string
}) {
	const { request, agentPath, name, url = 'https://mcp.example.com/mcp' } = options
	const { body } = await callApi<SavedAgent>({ request, path: `${agentPath}/definition` })
	const server = { name, url, transport: 'auto', approval: 'auto' }
	const saved = await callApi({
		request,
		method: 'POST',
		path: `${agentPath}/versions`,
		data: {
			definition: { ...body.definition, mcp: { ...body.definition.mcp, servers: [server] } },
		},
	})
	expect(saved.status).toBe(200)
}

/** What the API answers a caller without a live session. */
export const SIGN_IN_FIRST = { error: 'UNAUTHORIZED', message: 'Sign in first.' }

/** For toHaveURL: the page itself, not a URL that only mentions it (say, in a query). */
export const isSignInPage = (url: URL) => url.pathname === '/sign-in'

/** Asks the API who holds the member's session cookie, whatever the browser's own jar now has. */
export function getMe(options: { request: APIRequestContext; member: Member }) {
	return options.request.get('/api/v1/me', { headers: { cookie: cookieHeader(options.member) } })
}

/**
 * Ends the member's session as another device would, leaving the page its cookie. Pass Playwright's
 * `request` fixture: page.request shares the page's jar, which sign-out clears. It goes through the
 * server because writing D1 from here, while the dev server does, hits SQLITE_BUSY (see seed.ts).
 */
export async function revokeSession(options: { request: APIRequestContext; member: Member }) {
	const { request, member } = options
	const res = await request.post('/api/auth/sign-out', {
		headers: { cookie: cookieHeader(member), origin: new URL(member.cookie.url).origin },
		data: {},
	})
	expect(res.status()).toBe(200)
	// Sign-out answers 200 even when it found no session to end, so check that this one is gone.
	const me = await getMe(options)
	expect(me.status()).toBe(401)
	expect(await me.json()).toEqual(SIGN_IN_FIRST)
}

function cookieHeader({ cookie }: Member) {
	return `${cookie.name}=${cookie.value}`
}

/** Creates an agent from a template through the New agent dialog and opens its chat. */
export async function createAgent(page: Page, template = 'Assistant', name = template) {
	await page.goto('/agents')
	const dialog = page.getByRole('dialog')
	// A click that lands before hydration is lost, so re-click until the dialog appears.
	for (let attempt = 0; attempt < 5; attempt++) {
		await page.getByRole('button', { name: 'New agent' }).first().click()
		try {
			await expect(dialog).toBeVisible({ timeout: 2_000 })
			break
		} catch {
			// The click landed before hydration; try again.
		}
	}
	await expect(dialog).toBeVisible()
	await dialog.getByText(template, { exact: true }).click()
	await dialog.getByLabel('Name').fill(name)
	await dialog.getByRole('button', { name: 'Create agent' }).click()
	await expect(dialog).toBeHidden()
	await page.waitForURL(/\/chat\/agent_/)
	const viewport = page.viewportSize()
	if (viewport && viewport.width < 768) {
		await page.getByRole('tab', { name: 'Chat' }).click()
	}
	return new URL(page.url()).pathname.split('/').pop() as string
}

/**
 * Scrolls the way a person does (wheel over the content, never scrollIntoView, which also moves
 * overflow-hidden boxes) until `target` is in the viewport, and fails if it never gets there. A
 * negative `step` scrolls up.
 */
export async function scrollUntilVisible(page: Page, target: Locator, from?: Locator, step = 400) {
	const box = from ? await from.boundingBox() : null
	const viewport = page.viewportSize() ?? { width: 800, height: 600 }
	await page.mouse.move(
		box ? box.x + box.width / 2 : viewport.width / 2,
		box ? box.y + box.height / 2 : viewport.height / 2,
	)
	for (let i = 0; i < 40 && !(await isInViewport(target)); i++) {
		await page.mouse.wheel(0, step)
		await page.evaluate(
			() =>
				new Promise<void>((resolve) =>
					requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
				),
		)
	}
	await expect(target).toBeInViewport()
}

async function isInViewport(target: Locator) {
	return target.evaluate(
		(el) =>
			new Promise<boolean>((resolve) => {
				const observer = new IntersectionObserver(([entry]) => {
					observer.disconnect()
					resolve(entry.intersectionRatio > 0)
				})
				observer.observe(el)
			}),
	)
}

/** The sidebar is a sheet on phones: open it before using what it holds. */
export async function openSidebar(page: Page, isMobile: boolean) {
	if (!isMobile) return
	const sheet = page.getByRole('dialog', { name: 'Sidebar' })
	// The sheet may already be opening (it stays open after some actions), so retry rather than toggle twice.
	await expect(async () => {
		if (await sheet.isVisible()) return
		await page.getByRole('button', { name: 'Toggle Sidebar' }).first().click({ timeout: 2_000 })
		await expect(sheet).toBeVisible({ timeout: 2_000 })
	}).toPass()
}

/** The agent's side panel, opened from the menu under its name. */
export async function openAgentDetails(page: Page) {
	await page.getByRole('heading', { level: 1 }).getByRole('button').click()
	await page.getByRole('menuitem', { name: /^Details/ }).click()
}

/** The API path of an agent in the signed-in member's organization. */
export const agentPath = async (page: Page, agentId: string) => {
	const session = await callApi<{ session: { activeOrganizationId: string } }>({
		request: page.request,
		path: '/api/auth/get-session',
	})
	return `/api/v1/orgs/${session.body.session.activeOrganizationId}/agents/${agentId}`
}

type Definition = SavedAgent['definition'] & { workflows: unknown[] }

export const readDefinition = async (page: Page, agentId: string) =>
	(
		await callApi<{ definition: Definition }>({
			request: page.request,
			path: `${await agentPath(page, agentId)}/definition`,
		})
	).body.definition

/** Saves workflows without the settings page, for tests about what comes after. */
export async function saveWorkflows(options: {
	page: Page
	agentId: string
	workflows: unknown[]
}) {
	const { page, agentId, workflows } = options
	const definition = await readDefinition(page, agentId)
	const saved = await callApi({
		request: page.request,
		method: 'POST',
		path: `${await agentPath(page, agentId)}/versions`,
		data: { definition: { ...definition, workflows } },
	})
	expect(saved.status).toBe(200)
}

/** Drafts, waits for an approval, then sends. */
export const GATED_WORKFLOW = {
	name: 'gated',
	steps: [
		{ id: 'draft', type: 'agent', prompt: 'echo:Draft of {{input}}' },
		{
			id: 'approve',
			type: 'approval',
			needs: ['draft'],
			message: 'Send "{{steps.draft.text}}"?',
		},
		{ id: 'send', type: 'agent', needs: ['approve'], prompt: 'echo:Sent {{steps.draft.text}}' },
	],
}

interface OrgMembers {
	role: string
	members: Array<{ id: string; userId: string; role: string; email: string }>
	invitations: Array<{ id: string }>
}

export async function orgMembers(options: { request: APIRequestContext; orgId: string }) {
	const { status, body } = await callApi<OrgMembers>({
		request: options.request,
		path: `/api/v1/orgs/${options.orgId}/members`,
	})
	expect(status).toBe(200)
	return body
}

/** Adds a person to the owner's organization with a role, and makes it the one their app shows. */
export async function joinOrg(options: {
	owner: { request: APIRequestContext; orgId: string }
	request: APIRequestContext
	who: Member
	role?: 'owner' | 'admin'
}) {
	const { owner, request, who, role } = options
	const { orgId } = owner
	const invite = await callApi<{ id: string }>({
		request: owner.request,
		method: 'POST',
		path: `/api/v1/orgs/${orgId}/invites`,
	})
	const writes = [
		{ path: `/api/v1/invites/${invite.body.id}/accept` },
		{ path: '/api/auth/organization/set-active', data: { organizationId: orgId } },
	]
	for (const write of writes)
		expect((await callApi({ request, method: 'POST', ...write })).status, write.path).toBe(200)
	if (role) await setMemberRole({ owner, who, role })
}

export async function setMemberRole(options: {
	owner: { request: APIRequestContext; orgId: string }
	who: Member
	role: 'owner' | 'admin'
}) {
	const { owner, who, role } = options
	const { members } = await orgMembers(owner)
	const changed = await callApi({
		request: owner.request,
		method: 'POST',
		path: '/api/auth/organization/update-member-role',
		data: {
			organizationId: owner.orgId,
			memberId: members.find((m) => m.userId === who.user.id)?.id,
			role,
		},
	})
	expect(changed.status).toBe(200)
}

export async function pauseAgent(page: Page, agentId: string) {
	// A page that is still opening the agent's chat would have its connection refused.
	await page.goto('about:blank')
	const paused = await callApi({
		request: page.request,
		method: 'PUT',
		path: `${await agentPath(page, agentId)}/paused`,
		data: { paused: true },
	})
	expect(paused.status).toBe(200)
}

/** Signs an event as a sender would, with the secret the page showed, and posts it with no session. */
export async function sendEvent(options: {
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

/** The save bar's version badge: the history list above it names every version too. */
export const versionBadge = (page: Page, version: number) =>
	page.locator('[data-slot="badge"]').getByText(`Version ${version}`, { exact: true })
