import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { TestInfo } from '@playwright/test'
import { BASE_URL, createAgent, expect, GATED_WORKFLOW, saveWorkflows, test } from './fixtures'

const CLI = path.join(import.meta.dirname, '../../cli/src/main.ts')

/** The `hare` command on a machine of its own, signed in to nothing yet. */
function machine(testInfo: TestInfo) {
	const env = {
		...process.env,
		HARE_CONFIG_DIR: testInfo.outputPath('hare-config'),
		HARE_SERVER: BASE_URL,
	}
	const start = (args: string[], input = '') => {
		const child = spawn('bun', [CLI, ...args], { env })
		let stdout = ''
		let stderr = ''
		child.stdout.on('data', (chunk) => (stdout += String(chunk)))
		child.stderr.on('data', (chunk) => (stderr += String(chunk)))
		child.stdin.end(input)
		const done = new Promise<{ exitCode: number | null; stdout: string; stderr: string }>(
			(resolve, reject) => {
				child.on('error', reject)
				child.on('close', (exitCode) => resolve({ exitCode, stdout, stderr }))
			},
		)
		return { done, stderr: () => stderr }
	}
	/** Runs a command that should work, and returns what it printed. */
	const hare = async (args: string[], input?: string) => {
		const result = await start(args, input).done
		expect(result.exitCode, `hare ${args.join(' ')}\n${result.stderr}`).toBe(0)
		return result.stdout
	}
	return { start, hare }
}

test('the CLI signs in, runs an agent and a workflow, and loses access when revoked', async ({
	page,
	member,
}, testInfo) => {
	test.slow()
	const agentId = await createAgent(page, 'Assistant', 'Terminal')
	await saveWorkflows({ page, agentId, workflows: [GATED_WORKFLOW] })
	const { start, hare } = machine(testInfo)

	const login = start(['login', '--no-browser'])
	await expect.poll(login.stderr).toContain('/oauth2/authorize?')
	await page.goto(/https?:\/\/\S+/.exec(login.stderr())?.[0] ?? '')
	await expect(page.getByText('Authorize Hare CLI')).toBeVisible()
	await page.getByRole('button', { name: 'Allow', exact: true }).click()
	await expect(page.getByText('You are signed in to Hare')).toBeVisible()
	const signedIn = await login.done
	expect(signedIn.exitCode, signedIn.stderr).toBe(0)
	expect(signedIn.stdout).toContain(member.user.email)

	expect(await hare(['agents'])).toContain(agentId)
	expect(await hare(['run', 'Terminal', '-'], 'echo:from a pipe')).toContain('from a pipe')

	// The same operation through the generic command, with the organization filled in.
	const settings = JSON.parse(await hare(['call', 'getAgentDefinition', '--agent-id', agentId]))
	expect(settings.definition.name).toBe('Terminal')

	// The definition as a file: edited, compared, saved, and refused once it is out of date.
	const file = testInfo.outputPath('terminal.json')
	await hare(['pull', 'Terminal', file])
	const pulled = await readFile(file, 'utf8')
	const edited = JSON.parse(pulled)
	edited.definition.instructions = 'Answer from the file.'
	await writeFile(file, JSON.stringify(edited))
	expect(await hare(['diff', file])).toContain('+ "Answer from the file."')
	expect(await hare(['push', file])).toContain(`Saved version ${edited.version + 1}.`)
	expect(await hare(['push', file])).toContain('Already at version')
	await writeFile(file, pulled.replace('"name": "Terminal"', '"name": "Stale"'))
	const stale = await start(['push', file]).done
	expect(stale.exitCode, stale.stderr).toBe(1)
	expect(stale.stderr).toContain('--force')

	const waiting = await start(['workflow', 'start', agentId, 'gated', 'the plan', '--wait']).done
	expect(waiting.exitCode).toBe(1)
	const [, runId] = /hare workflow approve \S+ (\S+) approve/.exec(waiting.stderr) ?? []
	expect(runId, waiting.stderr).toBeTruthy()
	const finished = await hare(['workflow', 'approve', agentId, runId, 'approve', '--wait'])
	expect(finished).toContain('completed')
	expect(finished).toContain('Sent')

	await page.goto('/connected-apps')
	await expect(page.getByText('Hare CLI', { exact: true })).toBeVisible()
	await page.getByRole('button', { name: 'Revoke' }).click()
	await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()
	await expect(page.getByText('No connected apps')).toBeVisible()
	const revoked = await start(['agents']).done
	expect(revoked.exitCode).toBe(3)
	expect(revoked.stderr).toContain('hare login')
})
