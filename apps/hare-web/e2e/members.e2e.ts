import { expect, openSidebar, scrollUntilVisible, test } from './fixtures'
import { claimMember } from './seed'

test('create, copy and revoke invite links; a long list scrolls', async ({
	page,
	context,
	member: _,
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write'])
	await page.goto('/members')
	await expect(page.getByText('No pending invites')).toBeVisible()
	const create = page.getByRole('button', { name: 'Create invite link' })
	const invites = page.getByText('Member invite')
	for (let i = 1; i <= 8; i++) {
		await create.click()
		await expect(invites).toHaveCount(i)
	}
	await scrollUntilVisible(page, page.getByRole('button', { name: 'Revoke' }).last())

	await page.getByRole('button', { name: 'Copy' }).last().click()
	expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/invite\/[\w-]+$/)

	for (let i = 7; i >= 0; i--) {
		await page.getByRole('button', { name: 'Revoke' }).first().click()
		await expect(invites).toHaveCount(i)
	}
	await expect(page.getByText('No pending invites')).toBeVisible()
})

test('an invitee accepts a link and joins the org', async ({ page, browser, member, isMobile }) => {
	await page.goto('/members')
	await page.getByRole('button', { name: 'Create invite link' }).click()
	await expect(page.getByText('Member invite')).toBeVisible()
	const inviteId = await page.evaluate(async () => {
		const res = await fetch('/api/auth/organization/list-invitations')
		if (!res.ok) throw new Error(`list-invitations returned ${res.status}`)
		const list = (await res.json()) as Array<{ id: string; status: string }>
		return list.find((i) => i.status === 'pending')?.id
	})
	expect(typeof inviteId).toBe('string')
	expect(inviteId).toMatch(/^[\w-]+$/)
	// The invite page for this exact id is the one the invitee opens.
	const pending = await page.evaluate(async () => {
		const res = await fetch('/api/auth/organization/list-invitations')
		const list = (await res.json()) as Array<{ id: string; status: string }>
		return list.filter((i) => i.status === 'pending').map((i) => i.id)
	})
	expect(pending).toContain(inviteId)

	const invitee = await claimMember()
	const other = await browser.newContext({
		baseURL: 'http://localhost:5173',
		...(isMobile && { viewport: page.viewportSize() }),
	})
	await other.addCookies([invitee.cookie])
	const theirs = await other.newPage()
	await theirs.goto(`/invite/${inviteId}`, { waitUntil: 'networkidle' })
	await theirs.getByRole('button', { name: 'Accept invite' }).click()
	await expect(theirs).toHaveURL(/\/$/)
	await openSidebar(theirs, isMobile)
	await expect(
		theirs.getByRole('button', { name: new RegExp(member.user.name) }).first(),
	).toBeVisible()
	await other.close()

	await page.reload()
	await expect(page.getByText(invitee.user.email)).toBeVisible()
	await expect(page.getByText('No pending invites')).toBeVisible()
	// Accepting consumed the invitation: it is no longer pending server-side.
	const stillPending = await page.evaluate(async () => {
		const res = await fetch('/api/auth/organization/list-invitations')
		const list = (await res.json()) as Array<{ id: string; status: string }>
		return list.filter((i) => i.status === 'pending').map((i) => i.id)
	})
	expect(stillPending).not.toContain(inviteId)
})
