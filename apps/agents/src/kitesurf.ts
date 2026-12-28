// The browser tool on Kitesurf, Cloudflare's stateless CDP engine, reached through the Browser Run binding.
import {
	type BrowserBinding,
	type BrowserSource,
	connectBrowser,
	DEFAULT_BROWSER_SCOPE,
} from 'agents/browser'
import { type BrowserTool, browserTool } from 'agents/browser/ai-sdk'
import { withoutScreenshots } from './browser'

/**
 * Replaces the SDK's description, which promises a persistent Chrome that keeps tabs and logins between runs.
 * The limits quoted here are `browserTool`'s defaults.
 */
const DESCRIPTION = `Run JavaScript that drives a lightweight web browser (Kitesurf) over the Chrome DevTools Protocol (CDP).

Write an async arrow function, \`async () => { ... }\`, and return a small JSON value. Use the \`browser\` global to reach the browser. \`fetch\` is blocked and there is no file system or Node.js API.

## browser

- \`browser.cdp({ method, params?, sessionId?, timeoutMs? })\` sends a CDP command and returns its result without the JSON-RPC envelope. Page-scoped commands take \`sessionId: "active"\`: \`await browser.cdp({ method: "Page.navigate", params: { url }, sessionId: "active" })\` returns \`{ frameId, errorText? }\`. \`timeoutMs\` limits this one command. A failed command throws, and the error often says how to fix the call.
- \`browser.attachToTarget({ targetId })\` switches to an open tab, with \`targetId\` from \`Target.getTargets\`, and makes it active: \`sessionId: "active"\` points at it from then on. Returns \`{ sessionId }\` for that tab.
- \`browser.getDebugLog({ limit? })\` returns recent protocol traffic, newest last (50 entries unless \`limit\` says otherwise), each \`{ at, type, ... }\`. Use it when a command fails or times out.
- \`browser.clearDebugLog()\` forgets the traffic recorded so far, so the next \`getDebugLog\` shows only what follows.

## Rules

- Each run gets a new, empty browser that ends with the run. Tabs, cookies, logins and page state are gone afterwards, so finish the task in one run: navigate, act and read the result in the same function. You never start or close the browser.
- Page-scoped commands (Page.*, Runtime.*, DOM.*, Input.*, Network.*, Emulation.*) need sessionId: "active", your current tab; the first one opens a blank tab. Browser.* and Target.* commands take no sessionId.
- Target.createTarget opens a tab and makes it active. Tabs a page opens itself (popups, target=_blank links) don't become active: switch with browser.attachToTarget.
- Runtime.evaluate: pass returnByValue: true, or objects come back as a remote reference with no value, and awaitPromise: true for async expressions. The value is at result.value. A thrown error doesn't reject: check exceptionDetails.
- Page.navigate returns before the page loads and doesn't throw when it fails: check errorText, then poll document.readyState with Runtime.evaluate until it is 'complete'.
- Nothing answers a page's alert, confirm or prompt, and an open one can block the tab. Before a click that may open one, override window.alert, window.confirm and window.prompt with Runtime.evaluate.
- Pick out what you need inside Runtime.evaluate and return only that. Results over about 24,000 characters are cut short.
- Each run times out after 60s. Split a long job into runs that each start from a URL.
- Only a subset of CDP is supported, and the protocol can't be listed. If a command isn't found, do the same thing in the page with Runtime.evaluate.
- Video and WebGL don't work, logins don't last, and pages with bot challenges may fail. If a page is blocked, say so instead of retrying.
- Screenshots are not supported: a returned image is dropped. Read the page with Runtime.evaluate instead.
- If your code doesn't parse, the line number in the error counts from wrapper code, not yours. Check regex literals and escapes.`

/** Opens a new Kitesurf browser on every connect. It ends with its socket, so nothing carries over. */
export function kitesurfSource(binding: BrowserBinding): BrowserSource {
	return {
		name: 'kitesurf',
		connect: async ({ scope = DEFAULT_BROWSER_SCOPE } = {}) => ({
			name: 'kitesurf',
			sessionId: `kitesurf:${crypto.randomUUID()}`,
			scope,
			restarted: false,
			cdp: await connectBrowser(binding, { browser: 'kitesurf' }),
			setActiveTarget: async () => true,
			targetsInOtherScopes: async () => new Set<string>(),
			spec: async () => {
				throw new Error(
					'Kitesurf serves no protocol spec, so browser.spec() is not available. Send CDP commands with browser.cdp().',
				)
			},
		}),
	}
}

/** The `browser` tool on Kitesurf: one new browser per run, screenshots dropped. */
export function kitesurfTool(options: {
	binding: BrowserBinding
	loader: WorkerLoader
}): BrowserTool {
	const tool = browserTool({ browser: kitesurfSource(options.binding), loader: options.loader })
	// Set last: `withoutScreenshots` appends a correction to the SDK's description, which this one doesn't need.
	return { ...withoutScreenshots(tool), description: DESCRIPTION }
}
