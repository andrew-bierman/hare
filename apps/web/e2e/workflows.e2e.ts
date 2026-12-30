import type { Locator, Page } from '@playwright/test'
import {
	agentPath,
	callApi,
	createAgent,
	expect,
	GATED_WORKFLOW,
	readDefinition,
	saveWorkflows,
	test,
} from './fixtures'

const openAutomations = async (page: Page, agentId: string) => {
	await page.goto(`/settings/${agentId}`)
	await page.getByRole('tab', { name: 'Automations' }).click()
}

const save = async (page: Page, version: number) => {
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(page.getByText(`Version ${version}`, { exact: true })).toBeVisible()
}

const step = (page: Page | Locator, id: string) =>
	page.getByRole('group', { name: `Step ${id}`, exact: true })

const addWorkflow = async (page: Page, starter: 'Blank' | 'Draft, approve, send') => {
	await page.getByRole('button', { name: 'Add workflow' }).click()
	await page.getByRole('menuitem', { name: starter }).click()
}

test('renaming a step repairs the steps that use it, and the workflow saves', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await openAutomations(page, agentId)
	await addWorkflow(page, 'Draft, approve, send')

	await step(page, 'draft').getByLabel('Step name').fill('outline')
	await expect(step(page, 'send').getByLabel('Prompt')).toHaveValue(/\{\{steps\.outline\.text\}\}/)
	await expect(
		step(page, 'approve').getByRole('button', { name: 'outline', exact: true }),
	).toHaveAttribute('aria-pressed', 'true')

	await save(page, 2)
	const { workflows } = await readDefinition(page, agentId)
	expect(workflows).toMatchObject([
		{
			steps: [{ id: 'outline' }, { needs: ['outline'] }, { needs: ['approve'] }],
		},
	])
})

const workflowCard = (page: Page, name: string) =>
	page.getByRole('group', { name: `Workflow ${name}`, exact: true })

test('a failed save opens the step that uses a missing one and focuses its prompt', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await openAutomations(page, agentId)
	await addWorkflow(page, 'Draft, approve, send')
	const card = workflowCard(page, 'draft-approve-send')
	const prompt = step(card, 'send').getByLabel('Prompt')
	await prompt.fill('Use {{steps.x.text}}')
	// With two workflows neither opens by itself, so Save has to bring back both the tab and the card.
	await addWorkflow(page, 'Draft, approve, send')
	await page.getByRole('tab', { name: 'General' }).click()
	await page.getByRole('button', { name: 'Save', exact: true }).click()

	await expect(prompt).toBeFocused()
	await expect(prompt).toHaveAccessibleDescription(/No step has the id "x"/)

	// The card stays open while the fix is typed.
	await page.keyboard.press('ControlOrMeta+a')
	await page.keyboard.type('Now it is fixed')
	await expect(prompt).toBeFocused()
	await expect(prompt).toHaveValue('Now it is fixed')
	await save(page, 2)
})

test('a failed save opens the advanced options that hold the problem', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await openAutomations(page, agentId)
	await addWorkflow(page, 'Draft, approve, send')
	const hours = step(page, 'approve').getByLabel('Hours to wait for an answer')
	await step(page, 'approve').getByRole('button', { name: 'Advanced options for approve' }).click()
	await hours.fill('999')
	await page.getByRole('tab', { name: 'General' }).click()
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(hours).toBeFocused()
	await page.keyboard.press('ControlOrMeta+a')
	await page.keyboard.type('48')
	await expect(hours).toBeFocused()
	await expect(hours).toHaveValue('48')
	await save(page, 2)
})

test('a name used twice is reported at once, and goes when either step does', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await openAutomations(page, agentId)
	await addWorkflow(page, 'Draft, approve, send')
	const problem = page.getByText('Needs fixing', { exact: true })
	await step(page, 'send').getByLabel('Step name').fill('approve')
	await expect(problem).toBeVisible()
	await page.getByRole('button', { name: 'Remove approve' }).last().click()
	await expect(problem).toHaveCount(0)
	await save(page, 2)
})

test('steps are moved, removed and given a condition, and the saved workflow follows', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await openAutomations(page, agentId)
	await addWorkflow(page, 'Blank')
	await step(page, 'step').getByLabel('Prompt').fill('one')
	for (const [id, prompt] of [
		['step_2', 'two'],
		['step_3', 'three'],
	] as const) {
		await page.getByRole('button', { name: 'Add step' }).click()
		await page.getByRole('menuitem').first().click()
		await step(page, id).getByLabel('Prompt').fill(prompt)
	}

	// The open group goes along with its step.
	await step(page, 'step_3').getByRole('button', { name: 'Advanced options for step_3' }).click()
	await step(page, 'step_3').getByRole('button', { name: 'Move step_3 up' }).click()
	const third = step(page, 'step_3')
	await third.getByRole('switch', { name: 'Only run on a condition' }).click()
	await third.getByLabel('Value', { exact: true }).fill('5')
	await third.getByLabel('Field in structured output (optional)').fill('items.0.id')
	await third.getByRole('combobox', { name: 'Condition', exact: true }).click()
	await page.getByRole('option', { name: 'is', exact: true }).click()
	await step(page, 'step_2').getByRole('button', { name: 'Remove step_2' }).click()
	await expect(page.getByRole('button', { name: 'Add step' })).toBeFocused()

	await addWorkflow(page, 'Draft, approve, send')
	await workflowCard(page, 'draft-approve-send')
		.getByRole('button', { name: 'Remove workflow' })
		.click()
	await save(page, 2)
	const when = { step: 'step', path: 'items.0.id', op: 'equals', value: 5 }
	expect((await readDefinition(page, agentId)).workflows).toMatchObject([
		{
			name: 'workflow',
			steps: [
				{ id: 'step', prompt: 'one', needs: [] },
				{ id: 'step_3', prompt: 'three', needs: ['step'], when },
			],
		},
	])

	// A save loads the new version into the form, with every group closed again.
	const openAdvanced = () =>
		third.getByRole('button', { name: 'Advanced options for step_3' }).click()
	const choose = async (condition: string) => {
		await third.getByRole('combobox', { name: 'Condition', exact: true }).click()
		await page.getByRole('option', { name: condition, exact: true }).click()
	}
	const savedCondition = async () => {
		const [workflow] = (await readDefinition(page, agentId)).workflows as [
			{ steps: { when?: unknown }[] },
		]
		return workflow.steps[1]?.when
	}
	await openAdvanced()
	await third.getByLabel('Value', { exact: true }).fill('null')
	await choose('is not')
	await save(page, 3)
	expect(await savedCondition()).toEqual({ ...when, op: 'not_equals', value: null })

	await openAdvanced()
	await choose('has a value')
	await expect(third.getByLabel('Value', { exact: true })).toHaveCount(0)
	await save(page, 4)
	expect(await savedCondition()).toEqual({ step: 'step', path: 'items.0.id', op: 'exists' })
})

test('a workflow with every option set is unchanged by an unrelated save', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	const workflows = [
		{
			name: 'everything',
			description: 'All options',
			maxConcurrency: 5,
			triggers: { webhook: true },
			steps: [
				{
					id: 'a',
					type: 'agent',
					needs: [],
					join: 'all',
					agentId,
					prompt: '{{input}}',
					retries: 0,
					timeoutMinutes: 30,
					onError: 'continue',
				},
				{
					id: 'b',
					type: 'approval',
					needs: ['a'],
					join: 'any',
					when: { step: 'a', path: 'items.0.id', op: 'equals', value: 5 },
					message: 'Go?',
					timeoutHours: 168,
				},
				{
					id: 'c',
					type: 'sleep',
					needs: ['a', 'b'],
					join: 'any',
					when: { step: 'a', path: 'ok', op: 'not_equals', value: null },
					minutes: 5,
				},
			],
		},
	]
	await saveWorkflows({ page, agentId, workflows })
	await openAutomations(page, agentId)
	// The only workflow starts open, so every one of its controls is mounted when the agent is saved.
	await expect(step(page, 'c')).toBeVisible()
	await page.getByRole('tab', { name: 'General' }).click()
	await page.getByLabel('Description', { exact: true }).fill('Changed')
	await save(page, 3)
	const definition = await readDefinition(page, agentId)
	expect(definition.description).toBe('Changed')
	expect(definition.workflows).toEqual(workflows)
})

test('the webhook rule and the limits show where they apply', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	const sleep = (i: number) => ({ id: `s${i}`, type: 'sleep', minutes: 1 })
	await saveWorkflows({
		page,
		agentId,
		workflows: Array.from({ length: 9 }, (_unused, i) => ({
			name: `w${i}`,
			triggers: { webhook: i === 0 },
			steps: Array.from({ length: i === 0 ? 19 : 1 }, (_unused2, j) => sleep(j)),
		})),
	})
	await openAutomations(page, agentId)
	const first = page.getByRole('group', { name: 'Workflow w0', exact: true })
	await first.getByRole('button', { name: /^w0/ }).click()
	await first.getByRole('button', { name: 'Add step' }).click()
	await page.getByRole('menuitem', { name: 'Wait a while' }).click()
	await expect(first.getByRole('button', { name: 'Add step' })).toBeDisabled()

	await addWorkflow(page, 'Draft, approve, send')
	await expect(page.getByRole('button', { name: 'Add workflow' })).toBeDisabled()
	const added = page.getByRole('group', { name: 'Workflow draft-approve-send', exact: true })
	const webhook = added.getByRole('switch', { name: 'Start from the webhook' })
	await webhook.click()
	await page.getByRole('button', { name: 'Save', exact: true }).click()
	await expect(webhook).toBeFocused()
	await expect(webhook).toHaveAccessibleDescription(/"w0" already does/)
})

const openRuns = async (page: Page, agentId: string) => {
	await page.goto(`/workflows/${agentId}`)
	await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
}

const startRun = async (page: Page, input: string) => {
	await page.getByLabel('Input', { exact: true }).fill(input)
	await page.getByRole('button', { name: 'Run', exact: true }).click()
	await expect(page).toHaveURL(/[?&]run=/)
}

const runStep = (page: Page, id: string) =>
	page.getByRole('listitem', { name: `Step ${id}`, exact: true })

const runCard = (page: Page, workflow: string) =>
	page.getByRole('region', { name: `Run of ${workflow}`, exact: true })

const approval = (page: Page) => page.getByRole('region', { name: 'Approval approve', exact: true })

async function agentWith(page: Page, workflows: unknown[]) {
	const agentId = await createAgent(page)
	await saveWorkflows({ page, agentId, workflows })
	return agentId
}

test('a workflow is built, run, approved and finished in the browser', async ({
	page,
	member: _,
}) => {
	const agentId = await createAgent(page)
	await openAutomations(page, agentId)
	await addWorkflow(page, 'Draft, approve, send')
	await step(page, 'draft').getByLabel('Prompt').fill('echo:Draft of {{input}}')
	await step(page, 'send').getByLabel('Prompt').fill('echo:Sent {{steps.draft.text}}')
	await save(page, 2)

	await page.goto(`/chat/${agentId}`)
	await page.getByRole('heading').getByRole('button').click()
	await page.getByRole('menuitem', { name: 'Workflows' }).click()
	await startRun(page, 'the news')
	await expect(approval(page)).toContainText('Draft of the news')
	await expect(runStep(page, 'draft')).toContainText('Completed')
	await expect(runStep(page, 'draft')).toContainText('$')
	await expect(runStep(page, 'send')).toContainText('Not started')

	// The open run is part of the address. The clock lets the end of the test skip ahead.
	await page.clock.install()
	await page.reload()
	await approval(page).getByRole('button', { name: 'Approve', exact: true }).click()
	await expect(runStep(page, 'approve')).toContainText('Approved')
	await expect(runStep(page, 'send')).toContainText('Sent Draft of the news')
	await expect(runCard(page, 'draft-approve-send')).toContainText('Completed')
	await expect(page.getByRole('button', { name: 'Cancel run' })).toHaveCount(0)

	await expect(page.getByRole('list', { name: 'Runs' })).toContainText('Completed')

	// Nothing is running, so the page stops asking.
	let polls = 0
	page.on('request', (request) => {
		if (request.url().includes('/workflow-runs')) polls++
	})
	await page.clock.runFor(20_000)
	expect(polls).toBe(0)
})

test('a run is started and approved by keyboard alone, on a phone', async ({ page, member: _ }) => {
	await page.setViewportSize({ width: 390, height: 844 })
	const agentId = await agentWith(page, [GATED_WORKFLOW])
	await openRuns(page, agentId)
	const tabTo = async (name: string, role: 'button' | 'textbox') => {
		const target = page.getByRole(role, { name, exact: true })
		for (let i = 0; i < 40; i++) {
			if (await target.evaluate((el) => el === document.activeElement)) return
			await page.keyboard.press('Tab')
		}
		await expect(target).toBeFocused()
	}
	await tabTo('Input', 'textbox')
	await page.keyboard.type('keys')
	await tabTo('Run', 'button')
	await page.keyboard.press('Enter')
	await expect(approval(page)).toBeVisible()
	await tabTo('Approve', 'button')
	await page.keyboard.press('Enter')
	await expect(runStep(page, 'send')).toContainText('Sent Draft of keys')
})

test('rejecting stops the run with the reason, and a failed step shows its error', async ({
	page,
	member: _,
}) => {
	const agentId = await agentWith(page, [
		GATED_WORKFLOW,
		{
			name: 'breaks',
			steps: [{ id: 'only', type: 'agent', prompt: 'fail this turn', retries: 0 }],
		},
	])
	await openRuns(page, agentId)
	await startRun(page, 'x')
	await approval(page).getByLabel('Reason (optional)').fill('Too short')
	await approval(page).getByRole('button', { name: 'Reject', exact: true }).click()
	await expect(runStep(page, 'approve')).toContainText('Rejected: Too short')
	await expect(runCard(page, 'gated')).toContainText('Failed')

	await page.getByRole('combobox', { name: 'Workflow', exact: true }).click()
	await page.getByRole('option', { name: 'breaks', exact: true }).click()
	await startRun(page, 'x')
	await expect(runCard(page, 'breaks').getByRole('alert')).toContainText('Step "only"')
	await expect(runStep(page, 'only')).toContainText('Failed')
})

test('a waiting run is cancelled only after confirming', async ({ page, member: _ }) => {
	const agentId = await agentWith(page, [GATED_WORKFLOW])
	await openRuns(page, agentId)
	await startRun(page, 'x')
	await expect(approval(page)).toBeVisible()
	await page.getByRole('button', { name: 'Cancel run', exact: true }).click()
	const dialog = page.getByRole('dialog', { name: 'Cancel this run of gated?' })
	await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
	await expect(approval(page)).toBeVisible()
	await page.getByRole('button', { name: 'Cancel run', exact: true }).click()
	await dialog.getByRole('button', { name: 'Cancel run', exact: true }).click()
	await expect(runCard(page, 'gated')).toContainText('Cancelled')
	await expect(approval(page)).toHaveCount(0)
})

test.describe('refused requests', () => {
	// The refusals under test are 4xx answers, which the browser logs as errors.
	test.use({ allowConsoleErrors: true })

	test('an approval answered in another tab says so and then shows the run', async ({
		page,
		context,
		member: _,
	}) => {
		const agentId = await agentWith(page, [GATED_WORKFLOW])
		await openRuns(page, agentId)
		await startRun(page, 'x')
		await expect(approval(page)).toBeVisible()
		const other = await context.newPage()
		await other.goto(page.url())
		await expect(approval(other)).toBeVisible()
		// This page asks for news only after it has answered, like a tab that was asleep.
		let answered = () => {}
		const asleep = new Promise<void>((resolve) => {
			answered = resolve
		})
		await page.route('**/workflow-runs/**', async (route) => {
			if (route.request().method() === 'POST') answered()
			else await asleep
			await route.continue().catch(() => undefined)
		})
		await approval(other).getByRole('button', { name: 'Approve', exact: true }).click()
		await expect(approval(other)).toHaveCount(0)
		await approval(page).getByRole('button', { name: 'Reject', exact: true }).click()
		await expect(page.getByText('This step is not waiting for an answer.')).toBeVisible()
		await expect(runStep(page, 'approve')).toContainText('Approved')
		await expect(approval(page)).toHaveCount(0)
	})

	test('pressing Run again after a lost answer finds the run it had started', async ({
		page,
		member: _,
	}) => {
		const agentId = await agentWith(page, [GATED_WORKFLOW])
		await openRuns(page, agentId)
		const input = page.getByLabel('Input', { exact: true })
		const keys: string[] = []
		let release = () => {}
		const held = new Promise<void>((resolve) => {
			release = resolve
		})
		await page.route('**/workflow-runs', async (route) => {
			if (route.request().method() !== 'POST') return route.fallback()
			keys.push(route.request().postDataJSON().idempotencyKey)
			if (keys.length > 1) return route.fallback()
			// The server starts the run, and its answer never arrives.
			await route.fetch()
			await held
			await route.abort()
		})
		await input.fill('once')
		await page.getByRole('button', { name: 'Run', exact: true }).click()
		await expect(input).not.toBeEditable()
		release()
		await expect(page.locator('form').getByRole('alert')).toBeVisible()
		await expect(input).toHaveValue('once')

		await page.getByRole('button', { name: 'Run', exact: true }).click()
		await expect(approval(page)).toContainText('Draft of once')
		await expect(page.getByRole('list', { name: 'Runs' }).getByRole('listitem')).toHaveCount(1)
		expect(keys[1]).toBe(keys[0])

		await startRun(page, 'twice')
		await expect(page.getByRole('list', { name: 'Runs' }).getByRole('listitem')).toHaveCount(2)
		expect(keys[2]).not.toBe(keys[0])
	})

	test('a page that could not load its workflows loads them on Try again', async ({
		page,
		member: _,
	}) => {
		const agentId = await agentWith(page, [GATED_WORKFLOW])
		let failing = true
		await page.route(`**/agents/${agentId}/settings`, (route) =>
			failing ? route.fulfill({ status: 500, json: { message: 'Down' } }) : route.fallback(),
		)
		await page.goto(`/workflows/${agentId}`)
		await expect(page.getByText("Could not open this agent's workflows")).toBeVisible({
			timeout: 20_000,
		})
		failing = false
		await page.getByRole('button', { name: 'Try again' }).click()
		await expect(page.getByRole('button', { name: 'Run', exact: true })).toBeEnabled()
	})

	test('an unknown run says so', async ({ page, member: _ }) => {
		const agentId = await agentWith(page, [GATED_WORKFLOW])
		await page.goto(`/workflows/${agentId}?run=nope`)
		await expect(page.getByText('Run not found', { exact: true })).toBeVisible()
	})

	test('the sixth active run is refused and its input kept', async ({ page, member: _ }) => {
		const agentId = await agentWith(page, [
			{ name: 'waits', steps: [{ id: 'nap', type: 'sleep', minutes: 60 }] },
		])
		const path = `${await agentPath(page, agentId)}/workflow-runs`
		const started = await Promise.all(
			Array.from({ length: 5 }, () =>
				callApi({ request: page.request, path, method: 'POST', data: { workflow: 'waits' } }),
			),
		)
		expect(started.map((s) => s.status)).toEqual([200, 200, 200, 200, 200])
		await openRuns(page, agentId)
		await page.getByLabel('Input', { exact: true }).fill('sixth')
		await page.getByRole('button', { name: 'Run', exact: true }).click()
		await expect(
			page.getByText('At most 5 workflow runs can be active at once.', { exact: true }),
		).toBeVisible()
		await expect(page.getByLabel('Input', { exact: true })).toHaveValue('sixth')
	})
})

test('an agent with no workflows offers to add one', async ({ page, member: _ }) => {
	const agentId = await createAgent(page)
	await page.goto(`/workflows/${agentId}`)
	await page.getByRole('link', { name: 'Add a workflow' }).click()
	await expect(page.getByRole('tab', { name: 'Automations' })).toHaveAttribute(
		'aria-selected',
		'true',
	)
})
