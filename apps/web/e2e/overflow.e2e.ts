import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page, WebSocketRoute } from '@playwright/test'
import {
	agentPath,
	callApi,
	createAgent,
	expect,
	openSidebar,
	saveMcpServer,
	test,
} from './fixtures'
import { formatOverflowReport, type OverflowScanResult, scanOverflow } from './overflow-detector'
import { adminMember, busyMember, crowdedMember } from './seed'

// Worst-case horizontal overflow audit across widths, themes, and content-heavy states.
// - When SHOTS=<dir> is set, saves PNGs named `<page>-<state>-<width>-<theme>.png` (and `-partN`
//   for scrollable chat threads) into $SHOTS and writes the detector report to $SHOTS/report.txt.
// - When OVERFLOW_COLLECT_ONLY=1 is set, collects all issues across the entire matrix without failing
//   on the first violation (used for before2 reproduction / reporting).
// - In CI (default), asserts zero issues on every scanned state so regressions fail fast.

const SHOTS_DIR = process.env.SHOTS?.trim() || ''
const REPORT_FILE =
	process.env.OVERFLOW_REPORT?.trim() || (SHOTS_DIR ? join(SHOTS_DIR, 'report.txt') : '')
const PARTS_FILE = REPORT_FILE ? `${REPORT_FILE}.jsonl` : ''
const COLLECT_ONLY = process.env.OVERFLOW_COLLECT_ONLY === '1'

const WIDTHS = [
	{ width: 320, height: 740 },
	{ width: 390, height: 844 },
	{ width: 768, height: 1024 },
	{ width: 1024, height: 800 },
	{ width: 1440, height: 900 },
] as const

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

const CHAT_SOCKET = /\/agents\/hare-chat\//
const VOICE_SOCKET = /\/agents\/hare-voice|voice/i

// Worst-case text payloads
const LONG_UNBROKEN = 'Supercalifragilisticexpialidocious'.repeat(13) // 442 chars unbroken
const LONG_URL =
	'https://subdomain.example-very-long-hostname-for-overflow-testing.internal/api/v1/organizations/org_1234567890abcdef/agents/agent_0987654321fedcba/executions/exec_abcdefghijklmnopqrstuvwxyz0123456789/artifacts/report-with-an-extremely-long-filename-segment.json?redirect=https%3A%2F%2Fexample.com%2Fcallback%2Fvery%2Flong%2Fquery%2Fstring%2Fwith%2Fmany%2Fparameters%3Dtrue&token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0'
const LONG_INLINE_CODE = `very_long_inline_code_identifier_${'segment_'.repeat(18)}finalValue()`
const LONG_CODE_LINE = `const result = await fetch("${LONG_URL}", { headers: { Authorization: "Bearer ${'x'.repeat(120)}" } }).then((res) => res.json());`
const LONG_AGENT_NAME =
	'EnterpriseProductionMultiRegionAnalyticsOrchestrationAssistantAlphaBetaGammaDelta'
const LONG_TOOL_NAME =
	'mcp_enterprise_analytics_server__execute_deeply_nested_diagnostic_query_with_extended_metadata_payload'
const LONG_FILENAME = `Q4_2026_consolidated_financial_audit_and_infrastructure_telemetry_report_final_v12_${'segment'.repeat(8)}.txt`
const LONG_MODEL_ID =
	'@cf/meta/llama-4-maverick-17b-128e-instruct-fp8-experimental-ultra-long-provider-model-identifier-v2'

const WIDE_TABLE_HEADERS = Array.from({ length: 12 }, (_, i) => `Column_${i + 1}_Header`)
const WIDE_TABLE_ROW = Array.from({ length: 12 }, (_, i) => `cell_${i + 1}_value_data`)
const WIDE_MARKDOWN_TABLE = [
	`| ${WIDE_TABLE_HEADERS.join(' | ')} |`,
	`| ${WIDE_TABLE_HEADERS.map(() => '---').join(' | ')} |`,
	`| ${WIDE_TABLE_ROW.join(' | ')} |`,
	`| ${WIDE_TABLE_ROW.map((v) => `${v}_row2`).join(' | ')} |`,
].join('\n')

const RICH_MARKDOWN_REPLY = [
	`# ${'ExtremelyLongHeadingWord'.repeat(3)} Overview And Overflow Stress Test`,
	'',
	LONG_UNBROKEN,
	'',
	`Here is a very long URL: [${LONG_URL}](${LONG_URL})`,
	'',
	`Here is a bare very long URL: ${LONG_URL}`,
	'',
	`Here is long inline code: \`${LONG_INLINE_CODE}\` inside a regular sentence to verify wrapping.`,
	'',
	'```typescript',
	LONG_CODE_LINE,
	'```',
	'',
	WIDE_MARKDOWN_TABLE,
	'',
	`- Top-level list item with an unbroken token ${LONG_UNBROKEN.slice(0, 120)}`,
	`  - Nested list item with a long URL ${LONG_URL}`,
	`    - Deeply nested list item with inline code \`${LONG_INLINE_CODE.slice(0, 80)}\``,
	'',
	'$$',
	'\\int_{-\\infty}^{\\infty} e^{-x^2} \\, dx = \\sqrt{\\pi} + \\sum_{n=0}^{\\infty} \\frac{f^{(n)}(a)}{n!}(x-a)^n + \\lim_{k \\to \\infty} \\left(1 + \\frac{1}{k}\\right)^k',
	'$$',
	'',
	'```mermaid',
	'graph LR',
	'  A[VeryLongNodeNameForOverflowTestingStart] --> B[IntermediateProcessingStageWithLongLabel]',
	'  B --> C[FinalDestinationNodeWithExtendedIdentifier]',
	'```',
].join('\n')

function sanitizeName(s: string) {
	return s
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
}

async function setTheme(page: Page, theme: Theme) {
	await page.evaluate((t) => {
		localStorage.setItem('theme', t)
		const root = document.documentElement
		root.classList.remove('light', 'dark')
		root.classList.add(t)
		root.style.colorScheme = t
	}, theme)
	await settle(page)
}

async function settle(page: Page) {
	await page.evaluate(
		() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
	)
}

async function dismissToasts(page: Page) {
	const closeButtons = page.locator('[data-sonner-toast] [data-close-button]')
	const count = await closeButtons.count()
	for (let i = 0; i < count; i++) {
		await closeButtons
			.nth(i)
			.click({ timeout: 500 })
			.catch(() => {})
	}
	// Hide remaining persistent toasts via CSS without mutating React-owned DOM nodes (calling
	// .remove() triggers NotFoundError in React commitDeletionEffects).
	await page.evaluate(() => {
		if (!document.getElementById('overflow-hide-toasts')) {
			const style = document.createElement('style')
			style.id = 'overflow-hide-toasts'
			style.textContent = '[data-sonner-toaster] { display: none !important; }'
			document.head.appendChild(style)
		}
	})
}

async function ensureChatTab(page: Page, width?: number) {
	const chatTab = page.getByRole('tab', { name: 'Chat', exact: true })
	// When resizing below md, React's useIsMobile() updates after a render tick; wait briefly for the tab.
	if (width !== undefined && width < 768) {
		await chatTab.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => {})
	}
	if (await chatTab.isVisible().catch(() => false)) {
		const selected = await chatTab.getAttribute('aria-selected')
		if (selected !== 'true') {
			await chatTab.click()
			await settle(page)
		}
	}
}

function recordEntry(label: string, result: OverflowScanResult) {
	if (!PARTS_FILE) return
	mkdirSync(SHOTS_DIR || '.', { recursive: true })
	appendFileSync(PARTS_FILE, `${JSON.stringify({ label, result })}\n`)
}

async function saveShot(page: Page, filename: string, fullPage: boolean) {
	if (!SHOTS_DIR) return
	mkdirSync(SHOTS_DIR, { recursive: true })
	try {
		await page.screenshot({
			path: join(SHOTS_DIR, filename),
			fullPage,
		})
	} catch {
		await page.screenshot({
			path: join(SHOTS_DIR, filename),
			fullPage: false,
		})
	}
}

async function checkState(
	page: Page,
	pageName: string,
	stateName: string,
	width: number,
	theme: Theme,
	options?: { fullPage?: boolean },
) {
	const label = `${pageName}-${stateName}-${width}-${theme}`
	await dismissToasts(page)
	await settle(page)
	const result = await scanOverflow(page)
	recordEntry(label, result)

	const filename = `${sanitizeName(pageName)}-${sanitizeName(stateName)}-${width}-${theme}.png`
	await saveShot(page, filename, options?.fullPage ?? true)

	if (!COLLECT_ONLY && result.issues.length > 0) {
		const formatted = formatOverflowReport([{ label, result }])
		expect(result.issues, formatted).toEqual([])
	}
	return result
}

async function checkChatScrollParts(
	page: Page,
	pageName: string,
	stateName: string,
	width: number,
	theme: Theme,
	maxParts = 6,
) {
	await dismissToasts(page)
	await settle(page)

	const scrollInfo = await page.evaluate(() => {
		const log = document.querySelector('[role="log"]')
		if (!log) return null
		// StickToBottom puts the scrollable container INSIDE [role="log"]. Check descendants first, then ancestors.
		let best: Element | null = null
		let bestOverflow = 0
		const candidates: Element[] = [log, ...Array.from(log.querySelectorAll('*'))]
		for (let p = log.parentElement; p && p !== document.body; p = p.parentElement) {
			candidates.push(p)
		}
		for (const el of candidates) {
			const s = getComputedStyle(el)
			if (s.overflowY === 'auto' || s.overflowY === 'scroll') {
				const over = el.scrollHeight - el.clientHeight
				if (over > 20 && over > bestOverflow) {
					best = el
					bestOverflow = over
				}
			}
		}
		if (!best) return null
		best.setAttribute('data-overflow-scroll-target', '1')
		return { scrollHeight: best.scrollHeight, clientHeight: best.clientHeight }
	})

	if (!scrollInfo) {
		await checkState(page, pageName, stateName, width, theme, { fullPage: false })
		return
	}

	const step = Math.max(200, scrollInfo.clientHeight - 80)
	const maxTop = Math.max(0, scrollInfo.scrollHeight - scrollInfo.clientHeight)
	const positions: number[] = []
	for (let top = 0; top < maxTop && positions.length < maxParts - 1; top += step) {
		positions.push(top)
	}
	positions.push(maxTop)

	for (let i = 0; i < positions.length; i++) {
		const top = positions[i]
		await page.evaluate((scrollTop) => {
			const el = document.querySelector('[data-overflow-scroll-target="1"]')
			if (el) el.scrollTop = scrollTop
		}, top)
		await settle(page)
		const partLabel = positions.length > 1 ? `${stateName}-part${i + 1}` : stateName
		await checkState(page, pageName, partLabel, width, theme, { fullPage: false })
	}

	await page.evaluate(() => {
		const el = document.querySelector('[data-overflow-scroll-target="1"]')
		if (el) el.removeAttribute('data-overflow-scroll-target')
	})
}

async function checkMatrix(
	page: Page,
	pageName: string,
	stateName: string,
	options?: {
		themes?: readonly Theme[]
		widths?: readonly { width: number; height: number }[]
		beforeScan?: (width: number) => Promise<void>
		assertInViewport?: () => Locator
		scrollChatParts?: boolean
		maxParts?: number
		fullPage?: boolean
	},
) {
	const widths = options?.widths ?? WIDTHS
	const themes = options?.themes ?? THEMES
	for (const theme of themes) {
		await setTheme(page, theme)
		for (const vp of widths) {
			await page.setViewportSize(vp)
			await settle(page)
			if (options?.beforeScan) await options.beforeScan(vp.width)
			if (options?.assertInViewport) {
				const target = options.assertInViewport()
				await target.scrollIntoViewIfNeeded().catch(() => {})
				await expect(target).toBeVisible()
				await expect(target).toBeInViewport()
			}
			if (options?.scrollChatParts) {
				await checkChatScrollParts(page, pageName, stateName, vp.width, theme, options.maxParts)
			} else {
				await checkState(page, pageName, stateName, vp.width, theme, {
					fullPage: options?.fullPage,
				})
			}
		}
	}
}

function buildInjectedMessages() {
	const now = Date.now()
	return [
		{
			id: 'msg-user-1',
			role: 'user',
			metadata: { createdAt: now - 60_000 },
			parts: [
				{
					type: 'text',
					text: `Please inspect ${LONG_UNBROKEN.slice(0, 180)} and ${LONG_URL}`,
				},
				{
					type: 'file',
					url:
						'data:text/plain;base64,' +
						Buffer.from(`File preview content\n${LONG_UNBROKEN}\n${LONG_URL}`).toString('base64'),
					mediaType: 'text/plain',
					filename: LONG_FILENAME,
				},
			],
		},
		{
			id: 'msg-assistant-1',
			role: 'assistant',
			metadata: { createdAt: now - 45_000, model: LONG_MODEL_ID },
			parts: [
				{
					type: 'reasoning',
					text: `Analyzing very long reasoning token ${LONG_UNBROKEN} and URL ${LONG_URL} before calling tools.`,
					state: 'done',
				},
				{
					type: `tool-${LONG_TOOL_NAME}`,
					toolCallId: 'tc-running-1',
					state: 'input-available',
					input: { target: LONG_URL, token: LONG_UNBROKEN.slice(0, 200) },
				},
				{
					type: `tool-${LONG_TOOL_NAME}`,
					toolCallId: 'tc-done-1',
					state: 'output-available',
					input: { query: LONG_UNBROKEN.slice(0, 120) },
					output: {
						summary: LONG_UNBROKEN.slice(0, 260),
						url: LONG_URL,
						_toolOutput: {
							id: 'to_overflow_test_1',
							totalChars: 245000,
							totalLines: 4820,
							hint: 'Call read_tool_output to inspect the rest.',
						},
					},
				},
				{
					type: `tool-${LONG_TOOL_NAME}`,
					toolCallId: 'tc-error-1',
					state: 'output-error',
					input: { query: 'fail-overflow', endpoint: LONG_URL },
					errorText: `Error executing ${LONG_TOOL_NAME}: ${LONG_UNBROKEN.slice(0, 220)} at ${LONG_URL}`,
				},
				{
					type: `tool-${LONG_TOOL_NAME}_approval`,
					toolCallId: 'tc-approval-1',
					state: 'approval-requested',
					input: { endpoint: LONG_URL, payload: LONG_UNBROKEN.slice(0, 160) },
					approval: { id: 'appr-1' },
				},
				{
					type: 'tool-code_execution',
					toolCallId: 'tc-code-paused-1',
					state: 'output-available',
					input: { code: LONG_CODE_LINE },
					output: { status: 'paused', executionId: 'exec_paused_overflow_1' },
				},
				{
					type: 'text',
					text: `Completed analysis with model \`${LONG_MODEL_ID}\`. See citations below.`,
				},
				{
					type: 'source-url',
					sourceId: 'src-1',
					url: LONG_URL,
					title: `Extended Source Title ${LONG_UNBROKEN.slice(0, 90)}`,
				},
				{
					type: 'source-url',
					sourceId: 'src-2',
					url: 'https://docs.cloudflare.com/agents/model-context-protocol/authorization-and-extremely-long-reference-path',
					title: 'Cloudflare Agents MCP Authorization Reference',
				},
			],
		},
		{
			id: 'msg-task-1',
			role: 'user',
			metadata: {
				createdAt: now - 20_000,
				source: 'task',
				name: `background_task_${LONG_UNBROKEN.slice(0, 64)}`,
				status: 'error',
			},
			parts: [
				{
					type: 'text',
					text: `Background task finished:\n\nTask failed while fetching ${LONG_URL}\nDetails: ${LONG_UNBROKEN.slice(0, 220)}`,
				},
			],
		},
		{
			id: 'msg-queued-1',
			role: 'user',
			metadata: { createdAt: now - 5_000 },
			parts: [
				{
					type: 'text',
					text: `Queued follow-up message: ${LONG_UNBROKEN.slice(0, 160)} ${LONG_URL}`,
				},
			],
		},
	]
}

function buildInjectedElicitations() {
	const expiresAt = Date.now() + 5 * 60_000
	return [
		{
			id: 'elicit-form-1',
			mode: 'form',
			server: 'enterprise_mcp_server_with_a_very_long_name_for_overflow_checks',
			expiresAt,
			message: `Please provide extended configuration values for ${LONG_UNBROKEN.slice(0, 140)}`,
			fields: [
				{
					key: 'endpoint_url',
					label: `Target Endpoint URL (${LONG_UNBROKEN.slice(0, 50)})`,
					description: `Must be reachable from ${LONG_URL}`,
					type: 'text',
					format: 'uri',
					required: true,
					default: LONG_URL,
				},
				{
					key: 'mode_select',
					label: 'Execution mode with a very long descriptive label to test wrapping',
					type: 'select',
					required: false,
					options: [
						{ value: 'fast', label: `Fast mode ${LONG_UNBROKEN.slice(0, 40)}` },
						{ value: 'safe', label: 'Safe mode' },
					],
					default: 'fast',
				},
			],
		},
		{
			id: 'elicit-url-1',
			mode: 'url',
			server: 'oauth_mcp_server_with_a_very_long_identifier',
			expiresAt,
			message: `Authorize access to proceed with ${LONG_UNBROKEN.slice(0, 140)}`,
			url: LONG_URL,
		},
	]
}

function buildSubAgentFrames() {
	return [
		{
			type: 'agent-tool-event',
			parentToolCallId: 'tc-running-1',
			sequence: 1,
			event: {
				kind: 'started',
				runId: 'subrun-running-1',
				agentType: LONG_AGENT_NAME,
				inputPreview: { query: LONG_URL, note: LONG_UNBROKEN.slice(0, 120) },
				order: 1,
			},
		},
		{
			type: 'agent-tool-event',
			parentToolCallId: 'tc-running-1',
			sequence: 2,
			event: {
				kind: 'chunk',
				runId: 'subrun-running-1',
				body: `Streaming sub-agent output ${LONG_UNBROKEN.slice(0, 160)} ${LONG_URL}`,
			},
		},
		{
			type: 'agent-tool-event',
			parentToolCallId: 'tc-done-1',
			sequence: 3,
			event: {
				kind: 'started',
				runId: 'subrun-done-1',
				agentType: `${LONG_AGENT_NAME}_CompletedWorker`,
				inputPreview: { query: LONG_UNBROKEN.slice(0, 80) },
				order: 2,
			},
		},
		{
			type: 'agent-tool-event',
			parentToolCallId: 'tc-done-1',
			sequence: 4,
			event: {
				kind: 'finished',
				runId: 'subrun-done-1',
				summary: `Finished sub-agent run: ${LONG_UNBROKEN.slice(0, 140)} ${LONG_URL}`,
			},
		},
	]
}

// A click that can never succeed must fail fast: the tests' own long timeout would overrun the CI shard.
test.use({ actionTimeout: 30_000 })

test.describe('overflow audit', () => {
	test.setTimeout(360_000)
	test.skip(({ isMobile }) => isMobile, 'overflow audit drives its own 320-1440 width matrix')

	test.afterAll(() => {
		if (!PARTS_FILE || !REPORT_FILE) return
		try {
			const raw = readFileSync(PARTS_FILE, 'utf8').trim()
			if (!raw) return
			const entries = raw
				.split('\n')
				.map((line) => JSON.parse(line) as { label: string; result: OverflowScanResult })
			const report = formatOverflowReport(entries)
			writeFileSync(REPORT_FILE, `${report}\n`)
		} catch {
			// Ignore if nothing was written
		}
	})

	test('overflow detector self-test catches clipped inline code and clipped text node', async ({
		page,
	}) => {
		await page.setViewportSize({ width: 390, height: 600 })
		await page.setContent(`<!doctype html>
<html>
  <body style="margin:0; padding:16px; font-family: monospace;">
    <div id="box-code" data-slot="message-content" style="width:200px; overflow:hidden; border:1px solid #ccc;">
      <p style="margin:0;">Prefix <code id="clipped-code" style="white-space:nowrap;">very_long_inline_code_identifier_that_definitely_overflows_the_box()</code></p>
    </div>
    <div id="box-text" style="width:200px; overflow:hidden; border:1px solid #ccc; margin-top:16px;">
      <p id="clipped-text" style="margin:0; white-space:nowrap;">very_long_raw_text_node_without_wrapping_that_definitely_overflows_the_box</p>
    </div>
  </body>
</html>`)

		const result = await scanOverflow(page)
		const codeIssue = result.issues.find(
			(i) => i.selector.includes('#clipped-code') || i.text.includes('very_long_inline_code'),
		)
		const textIssue = result.issues.find(
			(i) =>
				i.kind === 'clipped-text' &&
				(i.selector.includes('#clipped-text') || i.text.includes('very_long_raw_text_node')),
		)
		expect(
			codeIssue,
			`Expected clipped inline <code> to be reported. Got: ${JSON.stringify(result.issues)}`,
		).toBeTruthy()
		expect(
			textIssue,
			`Expected clipped raw text node to be reported. Got: ${JSON.stringify(result.issues)}`,
		).toBeTruthy()
	})

	test('chat renders worst-case markdown reply without overflow (all widths on Chat tab, full scroll)', async ({
		page,
		member: _member,
	}) => {
		const agentId = await createAgent(page, 'Assistant', LONG_AGENT_NAME)
		await expect(page.getByText('Connected', { exact: true })).toBeVisible()

		const box = page.getByRole('textbox', { name: 'Message' })
		const submit = page.getByRole('button', { name: 'Submit', exact: true })
		await box.fill(`echo:${RICH_MARKDOWN_REPLY}`)
		await expect(submit).toBeEnabled()
		await box.press('Enter')

		// Wait for worst-case markdown elements to render
		const log = page.getByRole('log')
		await expect(log.getByText(LONG_UNBROKEN.slice(0, 40))).toBeVisible()
		await expect(log.locator('table').first()).toBeVisible()
		await expect(log.locator('pre').first()).toBeVisible()
		await expect(
			log.locator('code').filter({ hasText: 'very_long_inline_code' }).first(),
		).toBeVisible()
		await expect(log.locator('.katex, math').first()).toBeVisible()
		await expect(log.locator('[data-streamdown="mermaid-block"]').first()).toBeVisible()

		// Scroll the mermaid block into view so Streamdown's IntersectionObserver + debounce + idleCallback
		// actually triggers rendering, then assert the SVG appears before scanning.
		const mermaidBlock = log.locator('[data-streamdown="mermaid-block"]').first()
		await mermaidBlock.scrollIntoViewIfNeeded()
		await mermaidBlock
			.locator('svg')
			.first()
			.waitFor({ state: 'visible', timeout: 10_000 })
			.catch(() => {})
		await settle(page)

		await checkMatrix(page, 'chat', 'markdown', {
			beforeScan: async (width) => {
				await ensureChatTab(page, width)
			},
			assertInViewport: () => page.getByRole('log'),
			scrollChatParts: true,
			maxParts: 6,
		})

		// Side panel (inspector) tabs at ALL widths (including mobile sheet)
		await page.setViewportSize({ width: 1440, height: 900 })
		await page.keyboard.press('Control+.')
		await expect(page.getByRole('tab', { name: /^Apps/ }).first()).toBeVisible()

		await checkMatrix(page, 'chat', 'inspector-open', {
			beforeScan: async () => {
				const appsTab = page.getByRole('tab', { name: /^Apps/ }).first()
				if (!(await appsTab.isVisible().catch(() => false))) {
					await page.keyboard.press('Control+.')
				}
			},
			assertInViewport: () => page.getByRole('tab', { name: /^Apps/ }).first(),
			fullPage: false,
		})

		for (const tabName of ['Setup', 'Apps', 'Memory', 'Files']) {
			const tab = page.getByRole('tab', { name: new RegExp(`^${tabName}`) }).first()
			if (await tab.isVisible().catch(() => false)) {
				await tab.click()
				await settle(page)
				await checkMatrix(page, 'inspector', tabName.toLowerCase(), {
					fullPage: false,
				})
			}
		}

		// Configure pane via ?setup=1
		await page.goto(`/chat/${agentId}?setup=1`)
		await expect(page.getByText('Connected', { exact: true })).toBeVisible()
		await checkMatrix(page, 'chat', 'configure-open', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 768, height: 1024 },
				{ width: 1024, height: 800 },
				{ width: 1440, height: 900 },
			],
		})
	})

	test('chat renders injected tools (expanded), sub-agents, task tray, queued, attachments, elicitation, dialogs, voice dock', async ({
		page,
		member: _member,
	}) => {
		const injectedMessages = buildInjectedMessages()
		const injectedElicitations = buildInjectedElicitations()
		const subAgentFrames = buildSubAgentFrames()

		// Mock getUserMedia so voice call dock can start headless without hardware
		await page.addInitScript(() => {
			if (!navigator.mediaDevices) {
				Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true })
			}
			const fakeStream = () => {
				const ctx = new AudioContext()
				const dest = ctx.createMediaStreamDestination()
				return dest.stream
			}
			navigator.mediaDevices.getUserMedia = async () => fakeStream()
			navigator.mediaDevices.enumerateDevices = async () =>
				[
					{
						deviceId: 'mic-overflow-1',
						kind: 'audioinput',
						label:
							'Enterprise_Ultra_Long_Microphone_Device_Identifier_USB_Audio_Interface_Channel_1',
						groupId: 'grp-1',
						toJSON: () => ({}),
					},
				] as MediaDeviceInfo[]
		})

		let liveWs: WebSocketRoute | undefined
		await page.routeWebSocket(CHAT_SOCKET, (ws) => {
			liveWs = ws
			const server = ws.connectToServer()
			server.onMessage((frame) => {
				ws.send(frame)
			})
		})

		await page.routeWebSocket(VOICE_SOCKET, (ws) => {
			ws.onMessage(() => {})
		})

		const agentId = await createAgent(page, 'Assistant', LONG_AGENT_NAME)
		await expect(page.getByText('Connected', { exact: true })).toBeVisible()
		await expect.poll(() => Boolean(liveWs)).toBe(true)

		liveWs!.send(
			JSON.stringify({
				type: 'cf_agent_chat_messages',
				messages: injectedMessages,
				queuedMessageIds: ['msg-queued-1'],
			}),
		)
		for (const frame of subAgentFrames) {
			liveWs!.send(JSON.stringify(frame))
		}

		// Always be on Chat tab
		await ensureChatTab(page)

		const log = page.getByRole('log')
		await expect(log.getByText(LONG_FILENAME.slice(0, 24))).toBeVisible()
		// Resent until shown: the app's first getElicitations reply can land afterwards and empty the list.
		await expect(async () => {
			liveWs!.send(JSON.stringify({ type: 'hare_elicitations', pending: injectedElicitations }))
			await expect(page.locator('[data-elicitation-prompt="elicit-form-1"]')).toBeVisible({
				timeout: 1_000,
			})
		}).toPass()
		await expect(page.locator('[data-elicitation-prompt="elicit-url-1"]')).toBeVisible()
		await expect(log.getByText(/Queued/i).first()).toBeVisible()
		await expect(page.getByRole('region', { name: 'Running tasks' })).toBeVisible()

		// Expand tool rows so running/done/error long names/args/output are visible and scanned
		const toolButtons = log
			.locator('button')
			.filter({ hasText: /mcp_enterprise|diagnostic_query/i })
		const tbCount = await toolButtons.count()
		for (let i = 0; i < Math.min(tbCount, 6); i++) {
			await toolButtons
				.nth(i)
				.click()
				.catch(() => {})
		}
		await settle(page)

		await checkMatrix(page, 'chat', 'injected-states', {
			beforeScan: async (width) => {
				await ensureChatTab(page, width)
			},
			assertInViewport: () => page.getByRole('log'),
			scrollChatParts: true,
			maxParts: 6,
		})

		// Attachment preview dialog
		await ensureChatTab(page)
		const attachmentBtn = log
			.getByRole('button', { name: new RegExp(LONG_FILENAME.slice(0, 16)) })
			.first()
		if (await attachmentBtn.isVisible().catch(() => false)) {
			await attachmentBtn.click()
			const dialog = page.getByRole('dialog')
			await expect(dialog).toBeVisible()
			await checkMatrix(page, 'dialog', 'attachment-preview', { fullPage: false })
			await page.keyboard.press('Escape')
			await expect(dialog).toBeHidden()
		}

		// Tool output viewer dialog (via _toolOutput handle on tc-done-1)
		const inspectOutputBtn = log
			.getByRole('button', { name: /Inspect|View full|Open output/i })
			.first()
		if (await inspectOutputBtn.isVisible().catch(() => false)) {
			await inspectOutputBtn.click()
			const dialog = page.getByRole('dialog')
			if (await dialog.isVisible({ timeout: 2000 }).catch(() => false)) {
				await checkMatrix(page, 'dialog', 'tool-output-viewer', { fullPage: false })
				await page.keyboard.press('Escape')
			}
		}

		// Thread search dialog (Ctrl+K inside chat)
		await page.setViewportSize({ width: 1024, height: 800 })
		await page.keyboard.press('Control+k')
		const searchDialog = page.getByRole('dialog').filter({ hasText: /Search/i })
		if (await searchDialog.isVisible({ timeout: 2000 }).catch(() => false)) {
			await searchDialog.getByPlaceholder('Search messages…').fill('Supercalifragilistic')
			await settle(page)
			await checkMatrix(page, 'dialog', 'thread-search', { fullPage: false })
			await page.keyboard.press('Escape')
		}

		// Voice call dock (mocked getUserMedia + routeWebSocket)
		await page.setViewportSize({ width: 1024, height: 800 })
		await ensureChatTab(page)
		const callBtn = page.getByRole('button', { name: /^Call$/i }).first()
		if (await callBtn.isVisible().catch(() => false)) {
			await callBtn.click()
			const dock = page.getByRole('region', { name: /call/i }).first()
			if (await dock.isVisible({ timeout: 3000 }).catch(() => false)) {
				await checkMatrix(page, 'chat', 'voice-dock', {
					beforeScan: async (width) => {
						await ensureChatTab(page, width)
					},
					fullPage: false,
				})
				const endBtn = page.getByRole('button', { name: /End|Hang up/i }).first()
				await endBtn.click().catch(() => {})
			}
		}

		// Real turn error from stub model
		await page.setViewportSize({ width: 1024, height: 800 })
		await ensureChatTab(page)
		const box = page.getByRole('textbox', { name: 'Message' })
		await box.fill('fail this turn')
		await box.press('Enter')
		await expect(
			page
				.getByRole('alert')
				.filter({ hasText: /could not answer|went wrong/i })
				.first(),
		).toBeVisible()
		await checkMatrix(page, 'chat', 'turn-error', {
			beforeScan: async (width) => {
				await ensureChatTab(page, width)
			},
			assertInViewport: () =>
				page
					.getByRole('alert')
					.filter({ hasText: /could not answer|went wrong/i })
					.first(),
			fullPage: false,
		})

		expect(agentId).toBeTruthy()
	})

	test('app pages, populated states, model picker, MCP tools dialog, members dialogs, and sidebar do not overflow', async ({
		page,
		member: _member,
	}) => {
		const agentId = await createAgent(page, 'Assistant', LONG_AGENT_NAME)
		await saveMcpServer({
			request: page.request,
			agentPath: await agentPath(page, agentId),
			name: 'enterprise-mcp-server-long-name1',
		})

		// Standard member pages
		for (const p of [
			{ name: 'account', url: '/account' },
			{ name: 'connected-apps', url: '/connected-apps' },
			{ name: 'members', url: '/members' },
		]) {
			await page.goto(p.url)
			await settle(page)
			await checkMatrix(page, p.name, 'default')
		}

		// Members invite action + revoke confirmation dialog if rendered
		await page.goto('/members')
		const inviteBtn = page.getByRole('button', { name: /Create invite|Invite/i }).first()
		if (await inviteBtn.isVisible().catch(() => false)) {
			await inviteBtn.click()
			await settle(page)
			await checkMatrix(page, 'members', 'with-invite', {
				widths: [
					{ width: 320, height: 740 },
					{ width: 390, height: 844 },
					{ width: 768, height: 1024 },
					{ width: 1024, height: 800 },
					{ width: 1440, height: 900 },
				],
			})
		}

		// Settings: every tab + model picker combobox + MCP tools dialog
		await page.goto(`/settings/${agentId}`)
		await expect(page.getByRole('tablist').first()).toBeVisible()
		for (const tabLabel of ['General', 'Capabilities', 'Voice', 'Automations', 'Advanced']) {
			await page.getByRole('tab', { name: tabLabel, exact: true }).click()
			await settle(page)
			await checkMatrix(page, 'settings', tabLabel.toLowerCase(), {
				widths: [
					{ width: 320, height: 740 },
					{ width: 390, height: 844 },
					{ width: 768, height: 1024 },
					{ width: 1024, height: 800 },
					{ width: 1440, height: 900 },
				],
				themes: tabLabel === 'General' ? THEMES : ['light'],
			})
		}

		// Open the chat model picker, on the Advanced tab
		await page.getByRole('tab', { name: 'Advanced', exact: true }).click()
		await settle(page)
		const modelTrigger = page.getByLabel('Chat model')
		await expect(modelTrigger).toBeVisible()
		await modelTrigger.click()
		await settle(page)
		await checkMatrix(page, 'dialog', 'model-picker', { fullPage: false })
		await page.keyboard.press('Escape')

		// Open MCP tools dialog on Capabilities tab if inspect button is present
		await page.getByRole('tab', { name: 'Capabilities', exact: true }).click()
		await settle(page)
		const mcpInspectBtn = page.getByRole('button', { name: /Inspect live MCP tools/i }).first()
		if (await mcpInspectBtn.isVisible().catch(() => false)) {
			await mcpInspectBtn.click()
			const dialog = page.getByRole('dialog')
			if (await dialog.isVisible({ timeout: 3000 }).catch(() => false)) {
				await checkMatrix(page, 'dialog', 'mcp-tools', { fullPage: false })
				await page.keyboard.press('Escape')
			}
		}

		// New agent dialog
		await page.goto('/agents')
		await page.setViewportSize({ width: 390, height: 844 })
		await page.getByRole('button', { name: 'New agent' }).first().click()
		await expect(page.getByRole('dialog')).toBeVisible()
		await page.getByRole('dialog').getByRole('button', { name: 'Advanced' }).click()
		await checkMatrix(page, 'dialog', 'new-agent', { fullPage: false })
		await page.keyboard.press('Escape')

		// Mobile sidebar sheet
		await page.setViewportSize({ width: 320, height: 740 })
		await openSidebar(page, true)
		await expect
			.poll(() =>
				page
					.getByRole('dialog', { name: 'Sidebar' })
					.evaluate((el) => Math.round(el.getBoundingClientRect().left)),
			)
			.toBeGreaterThanOrEqual(0)
		await checkState(page, 'sidebar', 'mobile-open', 320, 'light', { fullPage: false })
		await page.keyboard.press('Escape')
	})

	test('populated home, usage, agents list, and admin views do not overflow', async ({
		page,
		context,
	}) => {
		// Busy member has seeded runs -> populated home & usage pages
		const busy = await busyMember()
		await context.addCookies([busy.cookie])
		for (const p of [
			{ name: 'home', url: '/' },
			{ name: 'usage', url: '/usage' },
		]) {
			await page.goto(p.url)
			await settle(page)
			await checkMatrix(page, p.name, 'populated')
		}

		// Crowded member has 30 agents -> populated agents list
		const crowded = await crowdedMember()
		await context.clearCookies()
		await context.addCookies([crowded.cookie])
		await page.goto('/agents')
		await settle(page)
		await checkMatrix(page, 'agents', 'populated')

		// Admin
		const admin = await adminMember()
		await context.clearCookies()
		await context.addCookies([admin.cookie])
		await page.goto('/admin')
		await expect(page.getByText('Organizations', { exact: true }).first()).toBeVisible()
		await checkMatrix(page, 'admin', 'default')

		expect(typeof callApi).toBe('function')
	})
})
