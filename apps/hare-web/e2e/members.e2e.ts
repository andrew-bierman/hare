import type { APIRequestContext, BrowserContext, Page } from '@playwright/test'
import {
	BASE_URL,
	test as base,
	callApi,
	expect,
	joinOrg,
	orgMembers,
	type SavedAgent,
	saveMcpServer,
	scrollUntilVisible,
} from './fixtures'
import { claimMember, type Member } from './seed'

const test = base.extend<{ signIn: (who?: Member) => Promise<BrowserContext> }>({
	/** Opens another browser context, signed in as `who` or signed out; all are closed after the test. */
	signIn: async ({ browser, page, isMobile }, use) => {
		const opened: BrowserContext[] = []
		await use(async (who) => {
			const context = await browser.newContext({
				baseURL: BASE_URL,
				...(isMobile && { viewport: page.viewportSize() }),
			})
			opened.push(context)
			if (who) await context.addCookies([who.cookie])
			return context
		})
		for (const context of opened) await context.close()
	},
})

const refused = (message: string) => ({ status: 403, body: { error: 'FORBIDDEN', message } })

test('create, copy and revoke invite links; a long list scrolls', async ({
	page,
	context,
	member,
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/members')
	await expect(page.getByText('No pending invites')).toBeVisible()
	const create = page.getByRole('button', { name: 'Create invite link' })
	const invites = page.getByText('Member invite')

	// Creating copies the link too, so let that finish and empty the clipboard before Copy.
	await create.click()
	await expect(invites).toHaveCount(1)
	await expect(page.getByText('Invite link copied to clipboard')).toBeVisible()
	const { invitations } = await orgMembers({ request: page.request, orgId: member.orgId })
	expect(invitations).toHaveLength(1)
	const link = `/invite/${invitations[0].id}`
	await page.evaluate(() => navigator.clipboard.writeText(''))
	await page.getByRole('button', { name: 'Copy' }).click()
	await expect
		.poll(() => page.evaluate(() => navigator.clipboard.readText()))
		.toBe(`${BASE_URL}${link}`)

	for (let i = 2; i <= 8; i++) {
		await create.click()
		await expect(invites).toHaveCount(i)
	}
	await scrollUntilVisible(page, page.getByRole('button', { name: 'Revoke' }).last())

	for (let i = 7; i >= 0; i--) {
		await page.getByRole('button', { name: 'Revoke' }).first().click()
		await expect(invites).toHaveCount(i)
	}
	await expect(page.getByText('No pending invites')).toBeVisible()

	// A revoked link is dead, on its page and in the API.
	await page.goto(link)
	await expect(page.getByText('This invite link has been revoked.')).toBeVisible()
	await expect(page.getByRole('button', { name: 'Accept invite' })).toHaveCount(0)
	expect(
		await callApi({
			request: page.request,
			method: 'POST',
			path: `/api/v1/invites/${invitations[0].id}/accept`,
		}),
	).toEqual({
		status: 400,
		body: { error: 'BAD_REQUEST', message: 'This invitation has been revoked.' },
	})
})

test('an invitee accepts a link and joins the org', async ({ page, member, signIn }) => {
	await page.goto('/members')
	await page.getByRole('button', { name: 'Create invite link' }).click()
	await expect(page.getByText('Member invite')).toBeVisible()
	const { invitations } = await orgMembers({ request: page.request, orgId: member.orgId })
	expect(invitations).toHaveLength(1)
	const inviteId = invitations[0].id
	expect(inviteId).toMatch(/^[\w-]+$/)

	const invitee = await claimMember()
	const theirs = await (await signIn(invitee)).newPage()
	await theirs.goto(`/invite/${invitations[0].id}`, { waitUntil: 'networkidle' })
	await theirs.getByRole('button', { name: 'Accept invite' }).click()
	await expect(theirs).toHaveURL(/\/$/)
	// Every seeded org has the same name, so tell them apart by id.
	const me = await callApi<{ activeOrganizationId: string }>({
		request: theirs.request,
		path: '/api/v1/me',
	})
	expect(me.body.activeOrganizationId).toBe(member.orgId)

	await page.reload()
	const row = page.locator('[data-slot="item"]').filter({ hasText: invitee.user.email })
	await expect(row.getByText('Member', { exact: true })).toBeVisible()
	await expect(page.getByText('No pending invites')).toBeVisible()
	// Accepting consumed the invitation: it is no longer pending server-side.
	const stillPending = await page.evaluate(async () => {
		const res = await fetch('/api/auth/organization/list-invitations')
		const list = (await res.json()) as Array<{ id: string; status: string }>
		return list.filter((i) => i.status === 'pending').map((i) => i.id)
	})
	expect(stillPending).not.toContain(inviteId)
})

test('a plain member reads the org but changes nothing until made an admin', async ({
	page,
	member: owner,
	signIn,
}) => {
	const org = `/api/v1/orgs/${owner.orgId}`
	const asOwner = page.request
	const { body: options } = await callApi<{
		templates: Array<{ id: string; modelId: string | null }>
	}>({ request: asOwner, path: `${org}/agents/options` })
	const template = options.templates.find((t) => t.id === 'assistant')
	const newAgent = (name: string) => ({
		templateId: template?.id,
		modelId: template?.modelId,
		name,
	})

	// The owner's agent has an MCP server with a header secret.
	const created = await callApi<{ id: string }>({
		request: asOwner,
		method: 'POST',
		path: `${org}/agents`,
		data: newAgent('Guarded'),
	})
	expect(created.status).toBe(200)
	const agentId = created.body.id
	const agentPath = `${org}/agents/${agentId}`
	const secretPath = `${agentPath}/mcp-servers/docs/secret`
	const secretBody = (headerName: string) => ({
		agentId,
		serverName: 'docs',
		headerName,
		secret: `e2e-secret-${crypto.randomUUID()}`,
	})
	await saveMcpServer({ request: asOwner, agentPath, name: 'docs' })
	const stored = await callApi({
		request: asOwner,
		method: 'PUT',
		path: secretPath,
		data: secretBody('X-Owner-Key'),
	})
	expect(stored.status).toBe(200)

	// Someone joins through an invite; a second invite stays pending.
	const invite = async () =>
		(
			await callApi<{ id: string }>({
				request: asOwner,
				method: 'POST',
				path: `${org}/invites`,
			})
		).body.id
	const [accepted, pending] = [await invite(), await invite()]
	const joiner = await claimMember()
	const joinerContext = await signIn(joiner)
	const asJoiner = joinerContext.request
	expect(
		await callApi({
			request: asJoiner,
			method: 'POST',
			path: `/api/v1/invites/${accepted}/accept`,
		}),
	).toEqual({ status: 200, body: { organizationId: owner.orgId, role: 'member' } })
	const switched = await callApi({
		request: asJoiner,
		method: 'POST',
		path: '/api/auth/organization/set-active',
		data: { organizationId: owner.orgId },
	})
	expect(switched.status).toBe(200)

	const { body: before } = await callApi<SavedAgent>({
		request: asOwner,
		path: `${agentPath}/definition`,
	})
	const orgState = async () => ({
		...(await orgMembers({ request: asOwner, orgId: owner.orgId })),
		agents: (await callApi({ request: asOwner, path: `${org}/agents` })).body,
		definition: (await callApi({ request: asOwner, path: `${agentPath}/definition` })).body,
		secret: (await callApi({ request: asOwner, path: secretPath })).body,
	})
	const untouched = await orgState()
	const newVersion = {
		method: 'POST',
		path: `${agentPath}/versions`,
		data: { definition: { ...before.definition, description: 'Changed by the joiner' } },
	} as const
	const newInvite = { method: 'POST', path: `${org}/invites` } as const

	const writes = [
		newInvite,
		{ method: 'DELETE', path: `${org}/invites/${pending}` },
		newVersion,
		{ method: 'POST', path: `${org}/agents`, data: newAgent('Uninvited') },
		{ method: 'PUT', path: secretPath, data: secretBody('X-Joiner-Key') },
		{ method: 'DELETE', path: secretPath },
	] as const

	await test.step('the pages are read-only', async () => {
		const theirs = await joinerContext.newPage()
		await theirs.goto('/members', { waitUntil: 'networkidle' })
		const row = theirs.locator('[data-slot="item"]').filter({ hasText: joiner.user.email })
		await expect(row.getByText('Member', { exact: true })).toBeVisible()
		await expect(theirs.getByText('Member invite')).toBeVisible()
		await expect(theirs.getByRole('button', { name: 'Create invite link' })).toHaveCount(0)
		await expect(theirs.getByRole('button', { name: 'Revoke' })).toHaveCount(0)

		await theirs.goto(`/settings/${agentId}`, { waitUntil: 'networkidle' })
		await expect(theirs.getByText('Only owners and admins can change this agent.')).toBeVisible()
		await expect(theirs.getByLabel('Name', { exact: true })).toBeDisabled()
		await theirs.getByRole('tab', { name: 'Capabilities' }).click()
		await expect(theirs.getByRole('combobox', { name: 'Web search' })).toBeDisabled()

		// They see that a secret is set, and under which header, but cannot replace or clear it.
		const control = theirs.locator('[data-mcp-header-secret-for="docs"]')
		await expect(control.getByText('Configured', { exact: true })).toBeVisible()
		await expect(control.getByLabel('Header name')).toHaveValue('X-Owner-Key')
		await expect(control.getByLabel('Header name')).toBeDisabled()
		await expect(control.getByLabel('Header secret')).toHaveValue('')
		await expect(control.getByLabel('Header secret')).toBeDisabled()
		await expect(control.getByRole('button', { name: 'Update secret' })).toBeDisabled()
		await expect(control.getByRole('button', { name: 'Clear secret' })).toBeDisabled()
		await expect(theirs.getByRole('button', { name: 'Remove docs' })).toBeDisabled()
	})

	await test.step('the API refuses their writes', async () => {
		for (const write of writes) {
			expect(
				await callApi({ request: asJoiner, ...write }),
				`${write.method} ${write.path}`,
			).toEqual(refused('Your role cannot do this.'))
		}
	})

	const { members } = await orgMembers({ request: asOwner, orgId: owner.orgId })
	const memberId = (who: Member) => members.find((m) => m.userId === who.user.id)?.id
	const setJoinerRole = (request: APIRequestContext) =>
		callApi({
			request,
			method: 'POST',
			path: '/api/auth/organization/update-member-role',
			data: { organizationId: owner.orgId, memberId: memberId(joiner), role: 'admin' },
		})

	await test.step('they cannot promote themselves or remove the owner', async () => {
		expect(await setJoinerRole(asJoiner)).toMatchObject({
			status: 403,
			body: { code: 'YOU_ARE_NOT_ALLOWED_TO_UPDATE_THIS_MEMBER' },
		})
		// Better Auth refuses a non-owner removing an owner with this status and code.
		expect(
			await callApi({
				request: asJoiner,
				method: 'POST',
				path: '/api/auth/organization/remove-member',
				data: { organizationId: owner.orgId, memberIdOrEmail: memberId(owner) },
			}),
		).toMatchObject({
			status: 400,
			body: { code: 'YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER' },
		})
	})

	await test.step('outsiders and signed-out visitors get nothing', async () => {
		const outsider = (await signIn(await claimMember())).request
		const visitor = (await signIn()).request
		const signInFirst = {
			status: 401,
			body: { error: 'UNAUTHORIZED', message: 'Sign in first.' },
		}
		for (const call of [{ path: `${org}/members` }, { path: secretPath }, newVersion]) {
			expect(await callApi({ request: outsider, ...call }), call.path).toEqual(
				refused('Not a member of this organization.'),
			)
			expect(await callApi({ request: visitor, ...call }), call.path).toEqual(signInFirst)
		}
	})

	expect(await orgState()).toEqual(untouched)

	// The same calls succeed for an admin, so the refusals above came from the role.
	await test.step('the owner makes them an admin, and the same writes work', async () => {
		expect((await setJoinerRole(asOwner)).status).toBe(200)
		for (const write of writes) {
			const { status } = await callApi({ request: asJoiner, ...write })
			expect(status, `${write.method} ${write.path}`).toBe(200)
		}
		const after = await orgState()
		expect(after.definition).toMatchObject({
			agent: { versionNumber: 3 },
			definition: { description: 'Changed by the joiner' },
		})
		expect(after.secret).toEqual({ configured: false, headerName: null, updatedAt: null })
		expect(after.members.find((m) => m.userId === joiner.user.id)?.role).toBe('admin')
		// One invite made, and the pending one revoked.
		expect(after.invitations).toHaveLength(1)
		expect(after.invitations[0].id).not.toBe(pending)
	})
})

const memberRow = (page: Page, who: Member) =>
	page.locator('[data-slot="item"]').filter({ hasText: who.user.email })

const openMenu = (page: Page, who: Member) =>
	memberRow(page, who)
		.getByRole('button', { name: /^Actions for / })
		.click()

const activeOrg = async (request: APIRequestContext) =>
	(await callApi<{ activeOrganizationId: string }>({ request, path: '/api/v1/me' })).body
		.activeOrganizationId

test('the owner makes a member a manager who can invite, then removes them', async ({
	page,
	member: owner,
	signIn,
}) => {
	const person = await claimMember()
	const context = await signIn(person)
	await joinOrg({
		owner: { request: page.request, orgId: owner.orgId },
		request: context.request,
		who: person,
	})
	const theirs = await context.newPage()
	await theirs.goto('/members', { waitUntil: 'networkidle' })
	await expect(theirs.getByRole('button', { name: 'Create invite link' })).toHaveCount(0)

	await page.goto('/members')
	await openMenu(page, person)
	await page.getByRole('menuitem', { name: 'Make manager', exact: true }).click()
	const dialog = page.getByRole('dialog')
	await expect(dialog).toContainText(`Make ${person.user.name} manager?`)
	// Closing without confirming changes nothing and returns to the menu's button.
	await page.keyboard.press('Escape')
	await expect(dialog).toBeHidden()
	await expect(memberRow(page, person).getByRole('button', { name: /^Actions for / })).toBeFocused()
	await expect(memberRow(page, person).getByText('Member', { exact: true })).toBeVisible()
	await openMenu(page, person)
	await page.getByRole('menuitem', { name: 'Make manager', exact: true }).click()
	await dialog.getByRole('button', { name: 'Make manager', exact: true }).click()
	await expect(memberRow(page, person).getByText('Manager', { exact: true })).toBeVisible()

	await theirs.reload({ waitUntil: 'networkidle' })
	await theirs.getByRole('button', { name: 'Create invite link' }).click()
	await expect(theirs.getByText('Member invite')).toBeVisible()

	await openMenu(page, person)
	await page.getByRole('menuitem', { name: 'Remove', exact: true }).click()
	await expect(dialog).toContainText(`Remove ${person.user.name}?`)
	await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
	await expect(memberRow(page, person)).toHaveCount(0)

	// Their next page load shows their own organization.
	await theirs.reload({ waitUntil: 'networkidle' })
	await expect(memberRow(theirs, person).getByText('Owner', { exact: true })).toBeVisible()
	await expect(memberRow(theirs, owner)).toHaveCount(0)
	expect(await activeOrg(context.request)).toBe(person.orgId)
})

test('a manager has no controls on an owner, and manages everyone else', async ({
	page,
	member: owner,
	signIn,
}) => {
	const ref = { request: page.request, orgId: owner.orgId }
	const [manager, person] = [await claimMember(), await claimMember()]
	const context = await signIn(manager)
	await joinOrg({ owner: ref, request: context.request, who: manager, role: 'admin' })
	await joinOrg({ owner: ref, request: (await signIn(person)).request, who: person })
	const theirs = await context.newPage()
	await theirs.goto('/members', { waitUntil: 'networkidle' })
	await expect(memberRow(theirs, owner)).toBeVisible()
	await expect(memberRow(theirs, owner).getByRole('button')).toHaveCount(0)
	await openMenu(theirs, person)
	await expect(theirs.getByRole('menuitem')).toHaveText(['Make manager', 'Remove'])
})

test.describe('refused change', () => {
	// The browser logs a refused request as an error.
	test.use({ allowConsoleErrors: true })

	test('says why and shows the row as it is now', async ({ page, member: owner, signIn }) => {
		const [manager, person] = [await claimMember(), await claimMember()]
		const theirContext = await signIn(manager)
		const ref = { request: page.request, orgId: owner.orgId }
		await joinOrg({ owner: ref, request: theirContext.request, who: manager, role: 'admin' })
		await joinOrg({ owner: ref, request: (await signIn(person)).request, who: person })
		const theirs = await theirContext.newPage()
		await theirs.goto('/members', { waitUntil: 'networkidle' })
		await openMenu(theirs, person)
		await theirs.getByRole('menuitem', { name: 'Remove', exact: true }).click()

		// The owner makes the same person an owner while the manager's question is open.
		const { members } = await orgMembers(ref)
		const promoted = await callApi({
			request: page.request,
			method: 'POST',
			path: '/api/auth/organization/update-member-role',
			data: {
				organizationId: owner.orgId,
				memberId: members.find((m) => m.userId === person.user.id)?.id,
				role: 'owner',
			},
		})
		expect(promoted.status).toBe(200)
		await theirs.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click()
		await expect(theirs.locator('[data-sonner-toast][data-type="error"]')).toContainText(
			'Only another owner can remove an owner.',
		)
		await expect(memberRow(theirs, person).getByText('Owner', { exact: true })).toBeVisible()
		await expect(memberRow(theirs, person).getByRole('button')).toHaveCount(0)
	})
})

test('a member can only leave, and then sees their own organization', async ({
	page,
	member: owner,
	signIn,
}) => {
	const person = await claimMember()
	const context = await signIn(person)
	await joinOrg({
		owner: { request: page.request, orgId: owner.orgId },
		request: context.request,
		who: person,
	})
	const theirs = await context.newPage()
	await theirs.goto('/members', { waitUntil: 'networkidle' })
	await expect(memberRow(theirs, owner).getByRole('button')).toHaveCount(0)
	await openMenu(theirs, person)
	await expect(theirs.getByRole('menuitem')).toHaveText(['Leave organization'])
	await theirs.getByRole('menuitem').click()
	await theirs
		.getByRole('dialog')
		.getByRole('button', { name: 'Leave organization', exact: true })
		.click()
	// The app moves without a reload.
	await expect(memberRow(theirs, person).getByText('Owner', { exact: true })).toBeVisible()
	await expect(memberRow(theirs, owner)).toHaveCount(0)
	expect(await activeOrg(context.request)).toBe(person.orgId)
	const { members } = await orgMembers({ request: page.request, orgId: owner.orgId })
	expect(members.map((m) => m.userId)).toEqual([owner.user.id])
})

test('the only owner is told why they cannot leave', async ({ page, member: owner }) => {
	await page.goto('/members')
	await openMenu(page, owner)
	await expect(page.getByRole('menuitem', { name: 'Leave organization' })).toBeDisabled()
	await expect(
		page.getByText('You are the only owner. Make someone else an owner first.'),
	).toBeVisible()
})
