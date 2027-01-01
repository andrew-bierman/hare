import type { Page, Response, WebSocketRoute } from '@playwright/test'
import {
	createAgent,
	expect,
	isSignInPage,
	revokeSession,
	SIGN_IN_FIRST,
	saveMcpServer,
	scrollUntilVisible,
	test,
} from './fixtures'

// hare-agents' test Worker answers with stub models (apps/agents/test/stub.ts): "Hello from Hare."
// by default, and 30 words at 50 ms each for a message containing "slowly".
const REPLY = 'Hello from Hare.'
const SLOW_REPLY = Array(30).fill('word').join(' ')
/** At least one word of the slow reply, and not all of it. */
const PARTIAL_SLOW_REPLY = /^\s*word(\s+word){0,28}\s*$/
/** A dollar amount as @hare/kit's formatMicroUsd writes it: up to six decimals for a stub-sized charge. */
const COST = /\$\d+\.\d{2,6}$/
/** The thread's socket; Vite's HMR has one of its own. */
const CHAT_SOCKET = /\/agents\/hare-chat\//

const messageBox = (page: Page) => page.getByRole('textbox', { name: 'Message' })
const submitButton = (page: Page) => page.getByRole('button', { name: 'Submit', exact: true })
const badge = (page: Page, label: 'Connected' | 'Reconnecting') =>
	page.getByText(label, { exact: true })
/** Messages in the thread that say exactly `text`. */
const said = (page: Page, text: string) => page.getByRole('log').getByText(text, { exact: true })
/** Slow replies in the thread, whole or not. */
const slowReplies = (page: Page) => page.getByRole('log').getByText(/^\s*(word\s*)+$/)
/** What the newest reply cost, in its More menu. Opens the menu, checks, and closes it. */
async function expectCharge(page: Page) {
	const log = page.getByRole('log')
	// A reply gets its actions once the turn ends; until then the last "More" is the member's own message.
	await expect(log.getByRole('button', { name: 'Retry' })).toBeVisible()
	const more = log.getByRole('button', { name: 'More' }).last()
	await more.click()
	await expect(page.getByTitle('Charged for this turn')).toContainText(COST)
	await page.keyboard.press('Escape')
}
/** The chat's own alerts; the Configure pane beside it may show others. */
const chatAlerts = (page: Page) =>
	page.getByRole('alert').filter({ hasText: /Reconnecting|could not answer/ })

async function openChat(page: Page) {
	await createAgent(page)
	await expect(badge(page, 'Connected')).toBeVisible()
}

async function send(page: Page, text: string) {
	await messageBox(page).fill(text)
	// Enter is ignored while Submit is disabled.
	await expect(submitButton(page)).toBeEnabled()
	await messageBox(page).press('Enter')
}

/**
 * Ids of the regenerate requests the page sends, and of every request the agent finishes. Only sockets
 * opened after this call are seen, so call it before the chat opens.
 */
function watchRegenerates(page: Page) {
	const sent: string[] = []
	const finished: string[] = []
	page.on('websocket', (ws) => {
		if (!CHAT_SOCKET.test(ws.url())) return
		ws.on('framesent', ({ payload }) => {
			if (!payload.includes('cf_agent_use_chat_request')) return
			const frame = JSON.parse(payload.toString()) as { id: string; init: { body: string } }
			// The request's own body is JSON inside the frame's JSON.
			const { trigger } = JSON.parse(frame.init.body) as { trigger: string }
			if (trigger === 'regenerate-message') sent.push(frame.id)
		})
		ws.on('framereceived', ({ payload }) => {
			if (!payload.includes('cf_agent_use_chat_response')) return
			const frame = JSON.parse(payload.toString()) as { id: string; done: boolean }
			if (frame.done) finished.push(frame.id)
		})
	})
	return { sent, finished }
}

/**
 * Puts the test between the page and the thread's socket, so "mid-reply" is a state it holds rather than
 * a 1.5 s window it races. Call before the chat opens. Playwright does not wait for route handlers, so
 * frames or connections still held when a test ends do not block its teardown.
 */
async function proxyChatSocket(page: Page) {
	let live: WebSocketRoute | undefined
	const tokens: (string | null)[] = []
	let held: (string | Buffer)[] = []
	let holding = false
	let onFirstDelta: (() => void) | undefined
	let network = Promise.resolve()

	await page.routeWebSocket(CHAT_SOCKET, async (ws) => {
		await network
		live = ws
		let greeted = false
		ws.connectToServer().onMessage((frame) => {
			if (!greeted) tokens.push(new URL(ws.url()).searchParams.get('hare_token'))
			greeted = true
			if (holding) {
				held.push(frame)
				return
			}
			ws.send(frame)
			if (onFirstDelta && frame.includes('text-delta')) {
				holding = true
				onFirstDelta()
				onFirstDelta = undefined
			}
		})
	})

	return {
		/** How many sockets the agent has answered on. */
		accepted: () => tokens.length,
		/** The connect token of the newest of them. */
		token: () => tokens.at(-1),
		/** Lets the next reply's first words through and holds what follows; resolves once it does. */
		holdMidReply: () =>
			new Promise<void>((resolve) => {
				onFirstDelta = resolve
			}),
		/** Delivers the held frames in order, and later ones as they come. */
		release() {
			holding = false
			for (const frame of held.splice(0)) live?.send(frame)
		},
		/** Drops the socket at both ends, losing what was held. No close code: some stop the client retrying. */
		async drop() {
			if (!live) throw new Error('No chat socket to drop')
			held = []
			holding = false
			await live.close()
		},
		/** Leaves new connections pending until the returned function is called. */
		holdReconnects() {
			let restore = () => {}
			network = new Promise((resolve) => {
				restore = resolve
			})
			return () => restore()
		},
	}
}

const isConnectToken = (r: Response) =>
	r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/connect-token')
const connectTokenResponse = (page: Page) => page.waitForResponse(isConnectToken)

test('send, stream a reply, see its cost, and retry it', async ({ page, member: _ }) => {
	const regenerates = watchRegenerates(page)
	await openChat(page)
	await send(page, 'hi there')
	await expect(said(page, 'hi there')).toHaveCount(1)
	await expect(said(page, REPLY)).toHaveCount(1)
	// The turn's charge and answering model show under the newest reply.
	await expectCharge(page)
	expect(regenerates.sent).toEqual([])

	await page.getByRole('log').getByRole('button', { name: 'Retry' }).click()
	// The new reply reads the same as the old one, so the socket is what shows it was asked for and given.
	await expect.poll(() => regenerates.sent).toHaveLength(1)
	await expect.poll(() => regenerates.finished).toContain(regenerates.sent[0])
	await expect(said(page, 'hi there')).toHaveCount(1)
	await expect(said(page, REPLY)).toHaveCount(1)
	await expectCharge(page)
})

test('stop a reply mid-stream, and queue a message behind one', async ({ page, member: _ }) => {
	const socket = await proxyChatSocket(page)
	await openChat(page)

	const midReply = socket.holdMidReply()
	await send(page, 'answer slowly')
	await midReply
	const stop = page.getByRole('button', { name: /Stop/ })
	await expect(stop).toBeVisible()
	// Esc stops the reply (the button does too; a toast can sit over it on a phone).
	await messageBox(page).press('Escape')
	socket.release()
	await expect(stop).toBeHidden()
	// Cut short: a reply nobody stopped would have all 30 words.
	await expect(slowReplies(page)).toHaveText([PARTIAL_SLOW_REPLY])
	// A failed turn's alert appears in the same render that takes Stop away.
	await expect(chatAlerts(page)).toHaveCount(0)
	// The thread takes the next message, so the stop left it healthy.
	await send(page, 'still there?')
	await expect(said(page, REPLY)).toHaveCount(1)
	await expectCharge(page)
	await expect(chatAlerts(page)).toHaveCount(0)

	await send(page, 'slowly again')
	await send(page, 'and then this')
	// Both may queue when an earlier reply is still winding down on a slow runner.
	const queued = page.getByText('Queued', { exact: true })
	await expect(queued.first()).toBeVisible()
	// One reply to "still there?" and one to "and then this".
	await expect(said(page, REPLY)).toHaveCount(2)
	await expect(queued).toHaveCount(0)
	// Each message landed exactly once, and the thread settled without an error alert.
	await expect(said(page, 'answer slowly')).toHaveCount(1)
	await expect(said(page, 'slowly again')).toHaveCount(1)
	await expect(said(page, 'and then this')).toHaveCount(1)
	await expect(chatAlerts(page)).toHaveCount(0)
})

test('a long thread scrolls back to its first message and down to its last', async ({
	page,
	member: _,
}) => {
	await openChat(page)
	const long = 'lorem ipsum '.repeat(60)
	for (let i = 1; i <= 4; i++) {
		await send(page, `message ${i} ${long}`)
		await expect(said(page, REPLY)).toHaveCount(i)
	}
	const log = page.getByRole('log')
	const first = log.getByText('message 1 lorem')
	await expect(first).not.toBeInViewport()
	await scrollUntilVisible(page, first, log, -400)
	await scrollUntilVisible(page, said(page, REPLY).last(), log)
	await expect(messageBox(page)).toBeInViewport()
})

test('the connected-apps notice is part of the thread: it scrolls away and stays dismissed', async ({
	page,
	member,
}) => {
	const agentId = await createAgent(page)
	// A server nothing answers at: its connection fails, so this member is asked to retry it.
	await saveMcpServer({
		request: page.request,
		agentPath: `/api/v1/orgs/${member.orgId}/agents/${agentId}`,
		name: 'docs',
	})
	const showChat = async () => {
		const viewport = page.viewportSize()
		if (viewport && viewport.width < 768) await page.getByRole('tab', { name: 'Chat' }).click()
		await expect(badge(page, 'Connected')).toBeVisible()
	}
	await page.reload()
	await showChat()

	// The first turn connects the agent's servers.
	await send(page, 'hello')
	await expect(said(page, REPLY)).toHaveCount(1)
	const log = page.getByRole('log')
	const notices = page.locator('[data-mcp-connections-notice]')
	// Inside the scrolling thread, not pinned above it.
	const notice = log.locator('[data-mcp-connections-notice]')
	await expect(notice).toBeVisible({ timeout: 45_000 })
	await expect(notices).toHaveCount(1)
	await expect(notice).toContainText('One connected app needs you')
	await expect(notice).toContainText('docs')
	await expect(notice.getByRole('button', { name: 'Retry' })).toBeVisible()

	// A thread longer than the screen follows its newest message, leaving the notice behind.
	const long = 'lorem ipsum '.repeat(60)
	for (let i = 1; i <= 4; i++) {
		await send(page, `message ${i} ${long}`)
		await expect(said(page, REPLY)).toHaveCount(i + 1)
	}
	await expect(notice).not.toBeInViewport()
	await expect(messageBox(page)).toBeInViewport()
	await scrollUntilVisible(page, notice, log, -400)

	// Dismissed for the browser session: gone now, and still gone after a reload.
	await notice.getByRole('button', { name: 'Dismiss connected apps notice' }).click()
	await expect(notices).toHaveCount(0)
	await page.reload()
	await showChat()
	await expect(said(page, REPLY)).toHaveCount(5)
	await send(page, 'still there?')
	await expect(said(page, REPLY)).toHaveCount(6)
	await expect(notices).toHaveCount(0)
	expect(
		await page.evaluate(
			(key) => window.sessionStorage.getItem(key),
			`hare:mcp-notice-dismissed:${agentId}`,
		),
	).toBe('docs:failed')
})

test('a connection lost mid-reply keeps the thread and the draft, then finishes the reply', async ({
	page,
	member: _,
}) => {
	const socket = await proxyChatSocket(page)
	await openChat(page)
	const midReply = socket.holdMidReply()
	await send(page, 'answer slowly')
	await midReply
	await expect(slowReplies(page)).toHaveText([PARTIAL_SLOW_REPLY])

	const restoreNetwork = socket.holdReconnects()
	const token = connectTokenResponse(page)
	await socket.drop()
	await expect(badge(page, 'Reconnecting')).toBeVisible()
	await expect(chatAlerts(page)).toHaveCount(1)
	await expect(chatAlerts(page)).toContainText('Reconnecting…')
	await expect(chatAlerts(page)).toContainText(
		'Showing your last messages while reconnecting to the agent.',
	)
	await expect(slowReplies(page)).toHaveText([PARTIAL_SLOW_REPLY])

	// A draft can be typed but not sent. Submit is also disabled while the box is empty, so type first.
	await messageBox(page).fill('still there?')
	await expect(submitButton(page)).toBeDisabled()
	await messageBox(page).press('Enter')
	await expect(messageBox(page)).toHaveValue('still there?')
	await expect(said(page, 'still there?')).toHaveCount(0)

	// With the new token in hand first, the socket is not swapped again once it is back.
	expect((await token).status()).toBe(200)
	restoreNetwork()
	await expect(badge(page, 'Connected')).toBeVisible()
	await expect(slowReplies(page)).toHaveText([SLOW_REPLY])
	await expect(said(page, 'answer slowly')).toHaveCount(1)
	await expect(chatAlerts(page)).toHaveCount(0)

	await expect(messageBox(page)).toHaveValue('still there?')
	await expect(submitButton(page)).toBeEnabled()
	await messageBox(page).press('Enter')
	await expect(said(page, 'still there?')).toHaveCount(1)
	await expect(said(page, REPLY)).toHaveCount(1)
	await expect(slowReplies(page)).toHaveText([SLOW_REPLY])
})

test('an idle connection that drops comes back with a new token and the same thread', async ({
	page,
	member: _,
}) => {
	const socket = await proxyChatSocket(page)
	await openChat(page)
	await send(page, 'hi there')
	await expect(said(page, REPLY)).toHaveCount(1)
	// The charge shows once the turn is over.
	await expectCharge(page)

	const before = socket.accepted()
	const minted: string[] = []
	page.on('response', async (response) => {
		if (!isConnectToken(response) || !response.ok()) return
		minted.push(((await response.json()) as { token: string }).token)
	})
	await socket.drop()
	await expect.poll(() => minted).toHaveLength(1)
	const token = minted[0]!
	await expect.poll(socket.accepted).toBeGreaterThan(before)
	await expect.poll(() => socket.token()).toBe(token)
	await expect(badge(page, 'Connected')).toBeVisible()
	await expect(said(page, 'hi there')).toHaveCount(1)
	await expect(said(page, REPLY)).toHaveCount(1)

	await send(page, 'and again')
	await expect(said(page, REPLY)).toHaveCount(2)
	await expect(said(page, 'hi there')).toHaveCount(1)
	await expect(said(page, 'and again')).toHaveCount(1)
	await expect(chatAlerts(page)).toHaveCount(0)
	// One drop asks for exactly one new token.
	expect(minted).toEqual([token])
})

// These two record how it works today, not a promise to members: the session is checked when a connect
// token is minted, so an open socket, or a token under five minutes old, outlives the session it came from.
test.describe('session ended elsewhere mid-reply', () => {
	// Requests the page makes after its session ends come back 401, which the browser logs.
	test.use({ allowConsoleErrors: true })

	test('an open socket finishes the reply; the next page load asks to sign in', async ({
		page,
		member,
		request,
	}) => {
		const socket = await proxyChatSocket(page)
		await openChat(page)
		const midReply = socket.holdMidReply()
		await send(page, 'answer slowly')
		await midReply
		await expect(slowReplies(page)).toHaveText([PARTIAL_SLOW_REPLY])

		const before = socket.accepted()
		await revokeSession({ request, member })
		socket.release()
		await expect(slowReplies(page)).toHaveText([SLOW_REPLY])
		await expect(said(page, 'answer slowly')).toHaveCount(1)
		await expect(chatAlerts(page)).toHaveCount(0)
		// The same socket throughout: nothing reconnected behind the test's back.
		expect(socket.accepted()).toBe(before)

		await page.reload()
		await expect(page).toHaveURL(isSignInPage)
	})

	test('a dropped socket is refused a new token and comes back on its old one', async ({
		page,
		member,
		request,
	}) => {
		const socket = await proxyChatSocket(page)
		await openChat(page)
		const midReply = socket.holdMidReply()
		await send(page, 'answer slowly')
		await midReply
		await expect(slowReplies(page)).toHaveText([PARTIAL_SLOW_REPLY])

		await revokeSession({ request, member })
		const before = socket.accepted()
		const oldToken = socket.token()
		expect(oldToken).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/)
		const token = connectTokenResponse(page)
		await socket.drop()
		const refused = await token
		expect(refused.status()).toBe(401)
		expect(await refused.json()).toEqual(SIGN_IN_FIRST)

		await expect.poll(socket.accepted).toBeGreaterThan(before)
		expect(socket.token()).toBe(oldToken)
		await expect(badge(page, 'Connected')).toBeVisible()
		await expect(slowReplies(page)).toHaveText([SLOW_REPLY])
		await expect(said(page, 'answer slowly')).toHaveCount(1)
		await expect(chatAlerts(page)).toHaveCount(0)

		await page.reload()
		await expect(page).toHaveURL(isSignInPage)
	})
})

test('a WebSocket dropped mid-stream reconnects without losing or duplicating the reply', async ({
	page,
	member: _,
}) => {
	// Capture every socket the chat opens so the test can kill one mid-reply.
	const sockets: { close: () => Promise<void> }[] = []
	await page.routeWebSocket('**/agents/hare-chat/**', (ws) => {
		sockets.push(ws)
		ws.connectToServer()
	})
	await createAgent(page)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	await expect.poll(() => sockets.length).toBeGreaterThan(0)

	await send(page, 'answer slowly')
	await expect(page.getByRole('button', { name: /Stop/ })).toBeVisible()
	const before = sockets.length
	// Drop the live socket while the stub is still streaming its 30-word reply.
	await sockets.at(-1)?.close()
	// A new socket must open: the client reconnected rather than sitting on a dead one.
	await expect.poll(() => sockets.length).toBeGreaterThan(before)
	await expect(page.getByText('Connected', { exact: true })).toBeVisible()
	// The reply still completes, exactly once, with the user message exactly once.
	// The stub answers a "slowly" message with 30 words, one every 50 ms.
	await expect(page.getByText(/word( word){29}/)).toHaveCount(1)
	await expect(page.getByText('answer slowly')).toHaveCount(1)
	await expect(page.getByRole('button', { name: /Stop/ })).toBeHidden()
	await expect(page.getByText('could not answer')).toBeHidden()
	await expectCharge(page)
})

test('the slash menu lists saved skills and fills the message box from the keyboard or a click', async ({
	page,
	member: _,
}) => {
	const skill = (slug: string, title: string) => ({
		slug,
		command: `/${slug}`,
		title,
		description: `${title} steps`,
	})
	// Routed before the chat opens, so it never needs a reload (which lands a phone on Configure).
	await page.route(/\/agents\/agent_[^/]+\/skills/, (route) =>
		route.fulfill({ json: { skills: [skill('brief', 'Brief'), skill('bugs', 'Bug triage')] } }),
	)
	await openChat(page)

	await messageBox(page).fill('/b')
	const options = page.getByRole('listbox', { name: 'Saved skills' }).getByRole('option')
	await expect(options).toHaveCount(2)
	await messageBox(page).press('ArrowDown')
	await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
	await messageBox(page).press('Tab')
	await expect(messageBox(page)).toHaveValue('/bugs ')

	await messageBox(page).fill('/b')
	await options.filter({ hasText: 'Brief' }).click()
	await expect(messageBox(page)).toHaveValue('/brief ')
	await expect(messageBox(page)).toBeFocused()
})

test("conversation search opens from the agent's menu and by keyboard", async ({
	page,
	member: _,
}) => {
	await openChat(page)
	const title = page.getByRole('heading').getByRole('button')
	const dialog = page.getByRole('dialog', { name: /history$/ })

	await title.click()
	await page.getByRole('menuitem', { name: 'Search conversation' }).click()
	await expect(dialog).toBeVisible()
	await page.keyboard.press('Escape')
	await expect(dialog).toBeHidden()
	await expect(title).toBeFocused()

	await page.keyboard.press('Control+k')
	await expect(dialog).toBeVisible()
})
