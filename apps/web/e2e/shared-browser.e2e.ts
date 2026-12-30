// People can share a browser: what one member left behind must not reach the next, or outlive a sign-out.
import type { Page } from '@playwright/test'
import { callApi, createAgent, expect, isSignInPage, openSidebar, test } from './fixtures'
import { claimMember, type Member } from './seed'

// Signing out ends the session mid-page, so requests that were in flight come back 401.
test.use({ allowConsoleErrors: true })

const messageBox = (page: Page) => page.getByRole('textbox', { name: 'Message' })
const connected = (page: Page) => page.getByText('Connected', { exact: true })

async function clickSignOut(options: { page: Page; member: Member; isMobile: boolean }) {
	const { page, member, isMobile } = options
	await openSidebar(page, isMobile)
	await page.getByRole('button', { name: new RegExp(member.user.email) }).click()
	await page.getByRole('menuitem', { name: 'Sign out' }).click()
}

test("an unsent message is not shown to the browser's next member", async ({
	page,
	context,
	member,
	isMobile,
}) => {
	const agentId = await createAgent(page)
	const invite = await callApi<{ id: string }>({
		request: page.request,
		method: 'POST',
		path: `/api/v1/orgs/${member.orgId}/invites`,
	})
	expect(invite.status).toBe(200)
	await expect(connected(page)).toBeVisible()
	await messageBox(page).fill('my private draft')
	// It survives a reload for the member who wrote it.
	await page.goto(`/chat/${agentId}`)
	await expect(messageBox(page)).toHaveValue('my private draft')
	await clickSignOut({ page, member, isMobile })
	await expect(page).toHaveURL(isSignInPage)

	const next = await claimMember()
	await context.addCookies([next.cookie])
	const accepted = await callApi({
		request: page.request,
		method: 'POST',
		path: `/api/v1/invites/${invite.body.id}/accept`,
	})
	expect(accepted.status).toBe(200)
	const switched = await callApi({
		request: page.request,
		method: 'POST',
		path: '/api/auth/organization/set-active',
		data: { organizationId: member.orgId },
	})
	expect(switched.status).toBe(200)
	await page.goto(`/chat/${agentId}`)
	await expect(connected(page)).toBeVisible()
	await expect(messageBox(page)).toHaveValue('')
})

test('signing out ends a voice call and releases the microphone', async ({
	page,
	member,
	isMobile,
}) => {
	// A tone in place of a microphone, with its tracks kept so the test can see them stop.
	await page.addInitScript(() => {
		const tracks: MediaStreamTrack[] = []
		Object.assign(window, { micTracks: tracks })
		navigator.mediaDevices.getUserMedia = async () => {
			const audio = new AudioContext()
			const tone = audio.createOscillator()
			const mic = audio.createMediaStreamDestination()
			tone.connect(mic)
			tone.start()
			tracks.push(...mic.stream.getTracks())
			return mic.stream
		}
	})
	const liveTracks = () =>
		page.evaluate(
			() =>
				(window as unknown as { micTracks: MediaStreamTrack[] }).micTracks.filter(
					(track) => track.readyState === 'live',
				).length,
		)

	const agentId = await createAgent(page)
	await page.goto(`/chat/${agentId}`)
	await expect(connected(page)).toBeVisible()
	await page.getByRole('button', { name: 'Call', exact: true }).click()
	await expect(page.getByRole('button', { name: 'End', exact: true })).toBeVisible()
	await expect(page.getByRole('button', { name: 'Mute' })).toBeVisible()
	await expect(page.getByRole('button', { name: /^Select microphone: ./ })).toBeVisible()
	await expect.poll(liveTracks).toBe(1)

	await clickSignOut({ page, member, isMobile })
	await expect(page).toHaveURL(isSignInPage)
	await expect.poll(liveTracks).toBe(0)
})

test('a refused sign-out says so instead of looking done', async ({ page, member, isMobile }) => {
	await page.goto('/members')
	await page.route('**/api/auth/sign-out', (route) =>
		route.fulfill({ status: 500, json: { message: 'Signing out is down.' } }),
	)
	await clickSignOut({ page, member, isMobile })
	await expect(page.getByText('Signing out is down.')).toBeVisible()
	await expect(page).toHaveURL((url) => url.pathname === '/members')
})
