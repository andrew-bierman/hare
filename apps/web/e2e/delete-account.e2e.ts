import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Page } from '@playwright/test'
import {
	BASE_URL,
	callApi,
	createAgent,
	expect,
	GATED_WORKFLOW,
	joinOrg,
	openSidebar,
	saveWorkflows,
	test,
} from './fixtures'
import { claimMember, type Member } from './seed'

// What is stored is read from the dev server's own SQLite files: the API cannot show what an account that is
// gone left behind, in D1 or in a Durable Object.
const STATE = '.wrangler/e2e/v3'

const sqliteFiles = (dir: string) =>
	existsSync(dir)
		? readdirSync(dir, { recursive: true, encoding: 'utf8' })
				.filter((file) => file.endsWith('.sqlite'))
				.map((file) => path.join(dir, file))
		: []

/** Every table's rows as one string per table, for the tables whose rows mention `text`. */
function tablesMentioning(file: string, text: string): string[] {
	const db = new DatabaseSync(file, { readOnly: true, readBigInts: true, timeout: 5_000 })
	try {
		const tables = db
			.prepare(
				"select name from sqlite_master where type = 'table' and sql not like 'create virtual%'",
			)
			.all() as Array<{ name: string }>
		return tables
			.filter(({ name }) =>
				db
					.prepare(`select * from "${name}"`)
					.all()
					.some((row) =>
						Object.values(row).some((value) =>
							(value instanceof Uint8Array
								? Buffer.from(value).toString('latin1')
								: String(value)
							).includes(text),
						),
					),
			)
			.map(({ name }) => name)
	} finally {
		db.close()
	}
}

/** The Durable Objects (and sub-agent facets) that hold `text`, as `file: tables`. */
const objectsMentioning = (text: string) =>
	sqliteFiles(`${STATE}/do`).flatMap((file) => {
		const tables = tablesMentioning(file, text)
		return tables.length > 0 ? [`${path.basename(file)}: ${tables.join(', ')}`] : []
	})

const d1Mentioning = (text: string) =>
	sqliteFiles(`${STATE}/d1`)
		.flatMap((file) => tablesMentioning(file, text))
		.sort()

const r2Mentioning = (text: string) =>
	sqliteFiles(`${STATE}/r2`).flatMap((file) => tablesMentioning(file, text))

/** Sends one chat message, uploads one file, and makes one API run, all carrying the marker. */
async function useAgent(options: { page: Page; orgId: string; agentId: string; marker: string }) {
	const { page, orgId, agentId, marker } = options
	await page.goto(`/chat/${agentId}`, { waitUntil: 'networkidle' })
	await expect(page.getByText('Connected', { exact: true }).first()).toBeAttached()
	const composer = page.getByRole('textbox', { name: 'Message' })
	await composer.fill(`chat ${marker}`)
	await composer.press('Enter')
	await expect(page.getByText('Hello from Hare.').first()).toBeVisible()
	const base = `/api/v1/orgs/${orgId}/agents/${agentId}`
	const upload = await page.request.post(`${base}/files`, {
		headers: { origin: BASE_URL },
		data: {
			filename: `${marker}.txt`,
			mediaType: 'text/plain',
			contentBase64: Buffer.from(`file ${marker}`).toString('base64'),
		},
	})
	expect(upload.status(), await upload.text()).toBe(200)
	const run = await callApi({
		request: page.request,
		method: 'POST',
		path: `${base}/runs`,
		data: { prompt: `run ${marker}` },
	})
	expect(run.status).toBe(200)
}

async function deleteAccount(page: Page, member: Member, isMobile: boolean) {
	await page.goto('/')
	await openSidebar(page, isMobile)
	await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
	await page.getByRole('menuitem', { name: 'Delete account' }).click()
	const dialog = page.getByRole('dialog', { name: 'Delete account' })
	await expect(dialog).toContainText('We keep billing records')
	await dialog.getByRole('button', { name: 'Delete account' }).click()
	await expect(dialog).toBeHidden({ timeout: 30_000 })
}

test.use({ allowConsoleErrors: true })

test('deleting an account leaves only the ledger of an organization nobody else belongs to', async ({
	page,
	member,
	isMobile,
}) => {
	const marker = `solo-${crypto.randomUUID()}`
	const { orgId, user } = member
	const agentId = await createAgent(page, 'Assistant', `Agent ${marker}`)
	await useAgent({ page, orgId, agentId, marker })
	// A finished step ran in an instance of its own; the run still waits, so its Workflow is live.
	await saveWorkflows({ page, agentId, workflows: [GATED_WORKFLOW] })
	const runs = `/api/v1/orgs/${orgId}/agents/${agentId}/workflow-runs`
	const started = await callApi({
		request: page.request,
		method: 'POST',
		path: runs,
		data: { workflow: 'gated', input: marker },
	})
	expect(started.status, JSON.stringify(started.body)).toBe(200)
	// The member's thread, the API run and the workflow step.
	await expect.poll(() => objectsMentioning(marker).length, { timeout: 30_000 }).toBeGreaterThan(2)
	expect(d1Mentioning(user.id)).toEqual(
		expect.arrayContaining(['agent_instances', 'ledger_entries', 'member', 'user']),
	)

	await deleteAccount(page, member, isMobile)

	// Instances are wiped by an alarm about a second after the account goes.
	await expect.poll(() => objectsMentioning(marker), { timeout: 20_000 }).toEqual([])
	await expect.poll(() => objectsMentioning(agentId), { timeout: 20_000 }).toEqual([])
	expect(r2Mentioning(marker)).toEqual([])
	expect(d1Mentioning(marker)).toEqual([])
	expect(d1Mentioning(user.email)).toEqual([])
	expect(d1Mentioning(user.id)).toEqual(['ledger_entries'])
	expect(d1Mentioning(agentId)).toEqual(['ledger_entries'])
	// The seeded credit grant keeps the organization, with no name of its own.
	expect(d1Mentioning('Deleted organization')).toContain('organization')
	expect((await page.request.get('/api/v1/me')).status()).toBe(401)
})

test("deleting an account keeps a shared organization, without the leaver's chats", async ({
	page,
	member: leaver,
	browser,
	isMobile,
}) => {
	const marker = `shared-${crypto.randomUUID()}`
	const { orgId } = leaver
	const agentId = await createAgent(page, 'Assistant', `Agent ${marker}`)
	const stayer = await claimMember()
	const context = await browser.newContext({ baseURL: BASE_URL })
	try {
		await context.addCookies([stayer.cookie])
		await joinOrg({
			owner: { request: page.request, orgId },
			request: context.request,
			who: stayer,
		})
		const theirPage = await context.newPage()
		await useAgent({ page, orgId, agentId, marker: `${marker}-leaver` })
		await useAgent({ page: theirPage, orgId, agentId, marker: `${marker}-stayer` })
		const kept = objectsMentioning(`${marker}-stayer`)
		expect(kept.length).toBeGreaterThan(1)

		await deleteAccount(page, leaver, isMobile)

		await expect.poll(() => objectsMentioning(`${marker}-leaver`), { timeout: 20_000 }).toEqual([])
		expect(d1Mentioning(leaver.user.email)).toEqual([])
		expect(objectsMentioning(`${marker}-stayer`)).toEqual(kept)

		// The member who stays owns the organization now, and their chat is where they left it.
		const { body } = await callApi<{ role: string; members: unknown[] }>({
			request: context.request,
			path: `/api/v1/orgs/${orgId}/members`,
		})
		expect(body).toMatchObject({ role: 'owner', members: [{ userId: stayer.user.id }] })
		await theirPage.goto(`/chat/${agentId}`)
		await expect(theirPage.getByText(`chat ${marker}-stayer`).first()).toBeVisible()
	} finally {
		await context.close()
	}
})
