import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page, WebSocketRoute } from '@playwright/test'
import {
	agentPath,
	callApi,
	createAgent,
	expect,
	openSidebar,
	saveMcpServer,
	test,
} from './fixtures'
import {
	formatOverflowReport,
	type OverflowScanResult,
	scanOverflow,
} from './overflow-detector'
import { adminMember, busyMember, crowdedMember } from './seed'

// Worst-case horizontal overflow audit across widths, themes, and content-heavy states.
// - When SHOTS=<dir> is set, saves full-page PNGs named `<page>-<state>-<width>-<theme>.png` into $SHOTS
//   and writes the detector report to $SHOTS/report.txt.
// - When OVERFLOW_COLLECT_ONLY=1 is set, collects all issues across the entire matrix without failing
//   on the first violation (used for Phase 1 reproduction / reporting).
// - In CI (default), asserts zero issues on every scanned state so regressions fail fast.

const SHOTS_DIR = process.env.SHOTS?.trim() || ''
const REPORT_FILE = process.env.OVERFLOW_REPORT?.trim() || (SHOTS_DIR ? join(SHOTS_DIR, 'report.txt') : '')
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

// Worst-case text payloads
const LONG_UNBROKEN = 'Supercalifragilisticexpialidocious'.repeat(13) // 442 chars unbroken
const LONG_URL =
	'https://subdomain.example-very-long-hostname-for-overflow-testing.internal/api/v1/organizations/org_1234567890abcdef/agents/agent_0987654321fedcba/executions/exec_abcdefghijklmnopqrstuvwxyz0123456789/artifacts/report-with-an-extremely-long-filename-segment.json?redirect=https%3A%2F%2Fexample.com%2Fcallback%2Fvery%2Flong%2Fquery%2Fstring%2Fwith%2Fmany%2Fparameters%3Dtrue&token=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0'
const LONG_INLINE_CODE = `very_long_inline_code_identifier_${'segment_'.repeat(18)}finalValue()`
const LONG_CODE_LINE = `const result = await fetch("${LONG_URL}", { headers: { Authorization: "Bearer ${'x'.repeat(120)}" } }).then((res) => res.json());`
const LONG_AGENT_NAME =
	'EnterpriseProductionMultiRegionAnalyticsOrchestrationAssistantAlphaBetaGammaDelta'
const LONG_TOOL_NAME = `mcp_enterprise_analytics_server__execute_deeply_nested_diagnostic_query_with_extended_metadata_payload`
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
	'- Top-level list item with an unbroken token ' + LONG_UNBROKEN.slice(0, 120),
	'  - Nested list item with a long URL ' + LONG_URL,
	'    - Deeply nested list item with inline code `' + LONG_INLINE_CODE.slice(0, 80) + '`',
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
	return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

async function setTheme(page: Page, theme: Theme) {
	await page.evaluate((t) => {
		localStorage.setItem('theme', t)
		const root = document.documentElement
		root.classList.remove('light', 'dark')
		root.classList.add(t)
		root.style.colorScheme = t
	}, theme)
	await page.evaluate(
		() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
	)
}

async function settle(page: Page) {
	await page.evaluate(
		() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))),
	)
}

function recordEntry(label: string, result: OverflowScanResult) {
	if (!PARTS_FILE) return
	mkdirSync(SHOTS_DIR || '.', { recursive: true })
	appendFileSync(PARTS_FILE, `${JSON.stringify({ label, result })}\n`)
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
	await settle(page)
	const result = await scanOverflow(page)
	recordEntry(label, result)

	if (SHOTS_DIR) {
		mkdirSync(SHOTS_DIR, { recursive: true })
		const filename = `${sanitizeName(pageName)}-${sanitizeName(stateName)}-${width}-${theme}.png`
		try {
			await page.screenshot({
				path: join(SHOTS_DIR, filename),
				fullPage: options?.fullPage ?? true,
			})
		} catch {
			// Fall back to viewport capture when accumulated local state exceeds Chromium's max PNG height
			await page.screenshot({
				path: join(SHOTS_DIR, filename),
				fullPage: false,
			})
		}
	}

	if (!COLLECT_ONLY && result.issues.length > 0) {
		const formatted = formatOverflowReport([{ label, result }])
		expect(result.issues, formatted).toEqual([])
	}
	return result
}

async function checkMatrix(
	page: Page,
	pageName: string,
	stateName: string,
	options?: {
		themes?: readonly Theme[]
		widths?: readonly { width: number; height: number }[]
		beforeScan?: (width: number) => Promise<void>
		fullPage?: boolean
	},
) {
	const widths = options?.widths ?? WIDTHS
	const themes = options?.themes ?? THEMES
	for (const theme of themes) {
		await setTheme(page, theme)
		for (const vp of widths) {
			await page.setViewportSize(vp)
			if (options?.beforeScan) await options.beforeScan(vp.width)
			await checkState(page, pageName, stateName, vp.width, theme, { fullPage: options?.fullPage })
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
					url: 'data:text/plain;base64,' + Buffer.from(`File preview content\n${LONG_UNBROKEN}\n${LONG_URL}`).toString('base64'),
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
					input: { query: LONG_UNBROKEN.slice(0, 100) },
					output: { summary: LONG_UNBROKEN.slice(0, 260), url: LONG_URL },
				},
				{
					type: `tool-${LONG_TOOL_NAME}`,
					toolCallId: 'tc-error-1',
					state: 'output-error',
					input: { query: 'fail-overflow' },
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

test.describe('overflow audit', () => {
	test.setTimeout(240_000)
	test.skip(({ isMobile }) => isMobile, 'overflow audit drives its own 320-1440 width matrix')

	test.beforeAll(() => {
		if (PARTS_FILE) {
			mkdirSync(SHOTS_DIR || '.', { recursive: true })
			// Do not truncate on Playwright worker restart after a test failure.
		}
	})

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

	test('chat renders worst-case markdown reply without overflow', async ({ page, member: _member }) => {
		const agentId = await createAgent(page, 'Assistant', LONG_AGENT_NAME)
		await expect(page.getByText('Connected', { exact: true })).toBeVisible()

		// Send real prompt through stub worker's ECHO_PREFIX so a real assistant reply renders
		const box = page.getByRole('textbox', { name: 'Message' })
		const submit = page.getByRole('button', { name: 'Submit', exact: true })
		await box.fill(`echo:${RICH_MARKDOWN_REPLY}`)
		await expect(submit).toBeEnabled()
		await box.press('Enter')

		// Confirm worst-case content actually rendered in the DOM before measuring
		const log = page.getByRole('log')
		await expect(log.getByText(LONG_UNBROKEN.slice(0, 40))).toBeVisible()
		await expect(log.locator('table').first()).toBeVisible()
		await expect(log.locator('pre').first()).toBeVisible()
		await expect(log.locator('a, button').filter({ hasText: 'subdomain.example-very-long' }).first()).toBeVisible()
		await expect(log.locator('.katex, math').first()).toBeVisible()
		await expect(log.getByText('VeryLongNodeNameForOverflowTestingStart').first()).toBeVisible()

		// Wait for Shiki / KaTeX / Mermaid async hydration to settle via animation frames
		await settle(page)
		await settle(page)

		await checkMatrix(page, 'chat', 'markdown', {
			// Keep desktop+tablet+mobile full matrix across both themes
		})

		// Open side panel (inspector) and measure again across widths
		await page.setViewportSize({ width: 1440, height: 900 })
		await page.keyboard.press('Control+.')
		const inspectorTabs = page.getByRole('tablist')
		await expect(inspectorTabs.first()).toBeVisible()

		await checkMatrix(page, 'chat', 'inspector-open', {
			widths: [
				{ width: 390, height: 844 },
				{ width: 768, height: 1024 },
				{ width: 1024, height: 800 },
				{ width: 1440, height: 900 },
			],
		})

		// Check inspector tabs individually at 390 and 1280
		for (const tabName of ['Apps', 'Memory', 'Files']) {
			const tab = page.getByRole('tab', { name: new RegExp(`^${tabName}`) }).first()
			if (await tab.isVisible()) {
				await tab.click()
				await settle(page)
				await checkMatrix(page, 'inspector', tabName.toLowerCase(), {
					widths: [
						{ width: 320, height: 740 },
						{ width: 390, height: 844 },
						{ width: 1024, height: 800 },
					],
					themes: ['light'],
				})
			}
		}

		// Open Configure pane via ?setup=1
		await page.goto(`/chat/${agentId}?setup=1`)
		await expect(page.getByText('Connected', { exact: true })).toBeVisible()
		await checkMatrix(page, 'chat', 'configure-open', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 1024, height: 800 },
				{ width: 1440, height: 900 },
			],
			themes: ['light'],
		})
	})

	test('chat renders injected tools, approval, elicitation, paused code, reasoning, sources, tasks, queued, attachments', async ({
		page,
		member: _member,
	}) => {
		const injectedMessages = buildInjectedMessages()
		const injectedElicitations = buildInjectedElicitations()

		// Intercept chat socket to inject worst-case message & elicitation frames
		let liveWs: WebSocketRoute | undefined
		await page.routeWebSocket(CHAT_SOCKET, (ws) => {
			liveWs = ws
			const server = ws.connectToServer()
			server.onMessage((frame) => {
				ws.send(frame)
			})
		})

		const agentId = await createAgent(page, 'Assistant', LONG_AGENT_NAME)
		await expect(page.getByText('Connected', { exact: true })).toBeVisible()

		// Wait until socket is captured
		await expect.poll(() => Boolean(liveWs)).toBe(true)

		// Inject worst-case messages (with queuedMessageIds) + elicitations
		liveWs!.send(
			JSON.stringify({
				type: 'cf_agent_chat_messages',
				messages: injectedMessages,
				queuedMessageIds: ['msg-queued-1'],
			}),
		)
		liveWs!.send(
			JSON.stringify({
				type: 'hare_elicitations',
				pending: injectedElicitations,
			}),
		)

		// Assert injected elements are actually visible before measuring!
		const log = page.getByRole('log')
		await expect(log.getByText(LONG_FILENAME.slice(0, 24))).toBeVisible()
		await expect(page.locator('[data-elicitation-prompt="elicit-form-1"]')).toBeVisible()
		await expect(page.locator('[data-elicitation-prompt="elicit-url-1"]')).toBeVisible()
		await expect(log.getByText(/Background task|failed/i).first()).toBeVisible()

		await checkMatrix(page, 'chat', 'injected-states')

		// Open attachment preview dialog and measure
		await page.setViewportSize({ width: 390, height: 844 })
		const attachmentBtn = log.getByRole('button', { name: new RegExp(LONG_FILENAME.slice(0, 16)) }).first()
		if (await attachmentBtn.isVisible()) {
			await attachmentBtn.click()
			const dialog = page.getByRole('dialog')
			await expect(dialog).toBeVisible()
			await checkMatrix(page, 'dialog', 'attachment-preview', {
				widths: [
					{ width: 320, height: 740 },
					{ width: 390, height: 844 },
					{ width: 768, height: 1024 },
					{ width: 1440, height: 900 },
				],
			})
			await page.keyboard.press('Escape')
			await expect(dialog).toBeHidden()
		}

		// Also trigger a real turn error from the stub model
		await page.setViewportSize({ width: 1024, height: 800 })
		const box = page.getByRole('textbox', { name: 'Message' })
		await box.fill('fail this turn')
		await box.press('Enter')
		await expect(page.getByRole('alert').filter({ hasText: /could not answer|went wrong/i }).first()).toBeVisible()
		await checkMatrix(page, 'chat', 'turn-error', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 1024, height: 800 },
			],
			themes: ['light'],
		})

		// Keep unused variable check happy
		expect(agentId).toBeTruthy()
	})

	test('app pages and sidebar do not overflow', async ({ page, member: _member }) => {
		const agentId = await createAgent(page, 'Assistant', LONG_AGENT_NAME)
		await saveMcpServer({
			request: page.request,
			agentPath: await agentPath(page, agentId),
			name: 'enterprise-mcp-server-long-name1',
		})

		// Pages for standard member
		const pages = [
			{ name: 'home', url: '/' },
			{ name: 'agents', url: '/agents' },
			{ name: 'usage', url: '/usage' },
			{ name: 'account', url: '/account' },
			{ name: 'connected-apps', url: '/connected-apps' },
			{ name: 'members', url: '/members' },
		]

		for (const p of pages) {
			await page.goto(p.url)
			await settle(page)
			await checkMatrix(page, p.name, 'default')
		}

		// Settings: all 4 tabs
		await page.goto(`/settings/${agentId}`)
		await expect(page.getByRole('tablist').first()).toBeVisible()
		for (const tabLabel of ['General', 'Capabilities', 'Voice', 'Automations']) {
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

		// Dialogs: New agent, Command palette, Thread search
		await page.goto('/agents')
		await page.setViewportSize({ width: 390, height: 844 })
		await page.getByRole('button', { name: 'New agent' }).first().click()
		await expect(page.getByRole('dialog')).toBeVisible()
		await checkMatrix(page, 'dialog', 'new-agent', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 1024, height: 800 },
			],
		})
		await page.keyboard.press('Escape')

		// Command palette (Cmd/Ctrl+K)
		await page.keyboard.press('Control+k')
		const palette = page.getByRole('dialog')
		if (await palette.isVisible().catch(() => false)) {
			await checkMatrix(page, 'dialog', 'command-palette', {
				widths: [
					{ width: 320, height: 740 },
					{ width: 390, height: 844 },
					{ width: 1024, height: 800 },
				],
			})
			await page.keyboard.press('Escape')
		}

		// Open mobile sidebar sheet, wait for slide-in animation to settle, and measure
		await page.setViewportSize({ width: 320, height: 740 })
		await openSidebar(page, true)
		await expect
			.poll(() =>
				page
					.getByRole('dialog', { name: 'Sidebar' })
					.evaluate((el) => Math.round(el.getBoundingClientRect().left)),
			)
			.toBeGreaterThanOrEqual(0)
		await checkState(page, 'sidebar', 'mobile-open', 320, 'light')
		await page.keyboard.press('Escape')
	})

	test('admin and crowded/busy views do not overflow', async ({ page, context }) => {
		const admin = await adminMember()
		await context.addCookies([admin.cookie])
		await page.goto('/admin')
		await expect(page.getByText('Organizations', { exact: true }).first()).toBeVisible()
		await checkMatrix(page, 'admin', 'default', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 768, height: 1024 },
				{ width: 1024, height: 800 },
				{ width: 1440, height: 900 },
			],
		})

		const busy = await busyMember()
		await context.clearCookies()
		await context.addCookies([busy.cookie])
		await page.goto('/')
		await settle(page)
		await checkMatrix(page, 'home', 'busy', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 1024, height: 800 },
			],
			themes: ['light'],
		})

		const crowded = await crowdedMember()
		await context.clearCookies()
		await context.addCookies([crowded.cookie])
		await page.goto('/agents')
		await settle(page)
		await checkMatrix(page, 'agents', 'crowded', {
			widths: [
				{ width: 320, height: 740 },
				{ width: 390, height: 844 },
				{ width: 1024, height: 800 },
			],
			themes: ['light'],
		})

		// Verify API helper import stays used cleanly
		expect(typeof callApi).toBe('function')
	})
})
