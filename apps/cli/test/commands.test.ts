import { describe, expect, it } from 'vitest'
import { CliError, EXIT } from '../src/errors'
import { TimedOutError, UnansweredError } from '../src/retry'
import { operation, runWith } from './helpers'

const agent = (id: string, name: string) => ({ id, name, status: 'active', modelId: 'm/1' })
const reply = {
	text: 'Hello.',
	output: null,
	model: 'm/1',
	answeredBy: 'm/2',
	fallback: true,
	costMicroUsd: 1_234,
}

describe('hare', () => {
	it('lists its commands and fails on an unknown one', async () => {
		const help = await runWith({ argv: [] })
		expect(help.exitCode).toBe(EXIT.ok)
		expect(help.stdout()).toContain('hare workflow')
		const unknown = await runWith({ argv: ['constructor'] })
		expect(unknown.exitCode).toBe(EXIT.usage)
		expect(unknown.stderr()).toContain('There is no command "constructor".')
	})

	it('shows a command its help without connecting', async () => {
		const { stdout, calls } = await runWith({ argv: ['run', 'Helper', '--help'] })
		expect(stdout()).toContain('hare run <agent>')
		expect(calls).toEqual([])
	})
})

describe('hare agents', () => {
	it('keeps an agent name on its own row, without control characters', async () => {
		const { stdout } = await runWith({
			argv: ['agents'],
			io: { stdoutIsTerminal: true },
			handlers: {
				listAgents: () => ({
					agents: [agent('agent_1', 'A\nfake  row\u001b[2J'), agent('agent_2', 'B')],
				}),
			},
		})
		const lines = stdout().split('\n')
		expect(lines).toHaveLength(3)
		expect(lines[1]).toMatch(/^A fake row\[2J\s+active\s+m\/1\s+agent_1$/)
	})
})

describe('hare run', () => {
	const handlers = {
		listAgents: () => ({ agents: [agent('agent_1', 'Reviewer'), agent('agent_2', 'reviewer')] }),
		runAgent: () => reply,
	}

	it('prints only the reply to stdout, and the cost beside it', async () => {
		const { stdout, stderr, calls, closed } = await runWith({
			argv: ['run', 'Reviewer', 'Say', 'hello'],
			handlers,
		})
		expect(stdout()).toBe('Hello.')
		expect(stderr()).toBe('$0.001234 · m/2 · fallback model')
		expect(calls[1]).toEqual({
			name: 'runAgent',
			args: {
				orgId: 'org_1',
				agentId: 'agent_1',
				prompt: 'Say hello',
				thread: 'isolated',
				idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
			},
		})
		expect(closed()).toBe(1)
	})

	it('reads the prompt from a pipe and skips the lookup for an id', async () => {
		const { calls } = await runWith({
			argv: ['run', 'agent_9', '--main', '--key', 'k1'],
			io: { input: 'from a pipe\n' },
			handlers,
		})
		expect(calls).toHaveLength(1)
		expect(calls[0].args).toMatchObject({
			agentId: 'agent_9',
			prompt: 'from a pipe',
			thread: 'main',
			idempotencyKey: 'k1',
		})
	})

	it('asks for an id when a name fits several agents', async () => {
		const { exitCode, stderr } = await runWith({ argv: ['run', 'REVIEWER', 'hi'], handlers })
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr()).toContain('2 agents are named "REVIEWER".')
		expect(stderr()).toContain('agent_1, agent_2')
	})

	it('says how to pick up a reply it stopped waiting for', async () => {
		const { exitCode, stderr, calls } = await runWith({
			argv: ['run', 'agent_1', 'hi', '--timeout', '5'],
			handlers: {
				runAgent: () => {
					throw new TimedOutError('late')
				},
			},
		})
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr()).toContain('No reply after 5 seconds.')
		expect(stderr()).toContain(`--key ${String(calls[0].args.idempotencyKey)}`)
	})

	it('picks up a lost reply with the same key', async () => {
		let attempts = 0
		const { exitCode, stdout, stderr, calls } = await runWith({
			argv: ['run', 'agent_1', 'hi'],
			handlers: {
				runAgent: () => {
					if (++attempts < 3) throw new UnansweredError('The connection was lost.')
					return { text: 'Done', costMicroUsd: 1, model: null, answeredBy: null, fallback: false }
				},
			},
		})
		expect(exitCode).toBe(EXIT.ok)
		expect(stdout()).toBe('Done')
		expect(calls).toHaveLength(3)
		expect(new Set(calls.map(({ args }) => args.idempotencyKey)).size).toBe(1)
		// Said once, however many tries it takes.
		expect(stderr().match(/Trying again/g)).toHaveLength(1)
	})

	it('gives up on a long outage and hands over the key', async () => {
		const { exitCode, stderr, calls } = await runWith({
			argv: ['run', 'agent_1', 'hi'],
			handlers: {
				runAgent: () => {
					throw new UnansweredError('Could not reach Hare.')
				},
			},
		})
		expect(exitCode).toBe(EXIT.failed)
		expect(calls).toHaveLength(9)
		expect(stderr()).toContain(`--key ${String(calls[0].args.idempotencyKey)}`)
	})

	it('does not repeat a refusal', async () => {
		const { exitCode, calls } = await runWith({
			argv: ['run', 'agent_1', 'hi'],
			handlers: {
				runAgent: () => {
					throw new CliError('No balance left.')
				},
			},
		})
		expect(exitCode).toBe(EXIT.failed)
		expect(calls).toHaveLength(1)
	})

	it('refuses an empty prompt before it connects', async () => {
		const { exitCode, calls } = await runWith({ argv: ['run', 'agent_1'], handlers })
		expect(exitCode).toBe(EXIT.usage)
		expect(calls).toEqual([])
	})
})

describe('hare workflow', () => {
	const step = (id: string, type: string, status: string) => ({
		id,
		type,
		status,
		text: null,
		error: null,
	})
	const view = (status: string, steps: ReturnType<typeof step>[]) => ({
		runId: 'run_1',
		workflow: 'nightly',
		status,
		error: null,
		costMicroUsd: 0,
		createdAt: 0,
		steps,
	})

	it('follows a run through a sleep until it completes', async () => {
		const views = [
			view('waiting', [step('nap', 'sleep', 'waiting')]),
			view('completed', [step('nap', 'sleep', 'completed')]),
		]
		const { exitCode, stderr, calls } = await runWith({
			argv: ['workflow', 'start', 'agent_1', 'nightly', 'go', '--wait'],
			handlers: {
				startWorkflowRun: () => view('queued', [step('nap', 'sleep', 'pending')]),
				getWorkflowRun: () => views.shift(),
			},
		})
		expect(exitCode).toBe(EXIT.ok)
		expect(calls.map(({ name }) => name)).toEqual([
			'startWorkflowRun',
			'getWorkflowRun',
			'getWorkflowRun',
		])
		expect(calls[0].args).toMatchObject({ workflow: 'nightly', input: 'go' })
		expect(stderr()).toBe('nap: waiting\nnap: completed')
	})

	it('keeps following, and starts one run, through lost connections', async () => {
		const answers = [
			() => view('queued', []),
			() => view('running', []),
			() => view('completed', []),
		]
		let calls = 0
		const flaky = () => {
			if (calls++ % 2 === 0) throw new UnansweredError('The connection was lost.')
			return answers.shift()?.()
		}
		const result = await runWith({
			argv: ['workflow', 'start', 'agent_1', 'nightly', '--wait'],
			handlers: { startWorkflowRun: flaky, getWorkflowRun: flaky },
		})
		expect(result.exitCode).toBe(EXIT.ok)
		const [first, second] = result.calls
		expect(second).toEqual(first)
		expect(result.calls).toHaveLength(6)
	})

	it('says how to follow a run again when it loses touch', async () => {
		let polls = 0
		const { exitCode, stderr } = await runWith({
			argv: ['workflow', 'show', 'agent_1', 'run_1', '--wait'],
			handlers: {
				getWorkflowRun: () => {
					if (polls++ > 0) throw new UnansweredError('Could not reach Hare.')
					return view('running', [])
				},
			},
		})
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr()).toContain('hare workflow show agent_1 run_1 --wait')
	})

	it('does not repeat a decision, which carries no key', async () => {
		const { calls } = await runWith({
			argv: ['workflow', 'approve', 'agent_1', 'run_1', 'ok'],
			handlers: {
				decideWorkflowApproval: () => {
					throw new UnansweredError('The connection was lost.')
				},
			},
		})
		expect(calls).toHaveLength(1)
	})

	it('stops at an approval, fails, and gives the command to answer it', async () => {
		const { exitCode, stderr } = await runWith({
			argv: ['workflow', 'show', 'agent_1', 'run_1', '--wait'],
			handlers: { getWorkflowRun: () => view('waiting', [step('ok', 'approval', 'waiting')]) },
		})
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr()).toContain('waiting for approval of ok')
		expect(stderr()).toContain('hare workflow approve agent_1 run_1 ok')
	})

	it('fails when the run it waited for failed', async () => {
		const { exitCode } = await runWith({
			argv: ['workflow', 'show', 'agent_1', 'run_1', '--wait', '--json'],
			handlers: { getWorkflowRun: () => view('failed', []) },
		})
		expect(exitCode).toBe(EXIT.failed)
	})

	it('sends a rejection with its reason', async () => {
		const { calls } = await runWith({
			argv: ['workflow', 'reject', 'agent_1', 'run_1', 'ok', '--reason', 'Not yet'],
			handlers: { decideWorkflowApproval: () => view('cancelled', []) },
		})
		expect(calls[0].args).toEqual({
			orgId: 'org_1',
			agentId: 'agent_1',
			runId: 'run_1',
			stepId: 'ok',
			approved: false,
			reason: 'Not yet',
		})
	})

	it('names the operands it is missing', async () => {
		const { exitCode, stderr } = await runWith({
			argv: ['workflow', 'approve', 'agent_1', 'run_1'],
		})
		expect(exitCode).toBe(EXIT.usage)
		expect(stderr()).toContain('takes <agent> <run> <step>')
	})
})

describe('hare call', () => {
	const operations = [
		operation(
			'setAgentPaused',
			{
				properties: {
					orgId: { type: 'string' },
					agentId: { type: 'string' },
					paused: { type: 'boolean' },
				},
				required: ['orgId', 'agentId', 'paused'],
			},
			{ annotations: { readOnlyHint: false } },
		),
		operation(
			'revokeInvite',
			{ properties: { invitationId: { type: 'string' } }, required: ['invitationId'] },
			{ annotations: { destructiveHint: true } },
		),
	]
	const handlers = { setAgentPaused: () => ({ paused: true }), revokeInvite: () => ({ ok: true }) }

	it('fills in the organization and lets flags win over --args', async () => {
		const { stdout, calls } = await runWith({
			argv: ['call', 'set-agent-paused', '--args', '{"agentId":"a","paused":false}', '--paused'],
			operations,
			handlers,
		})
		expect(calls[0]).toEqual({
			name: 'setAgentPaused',
			args: { orgId: 'org_1', agentId: 'a', paused: true },
		})
		expect(JSON.parse(stdout())).toEqual({ paused: true })
	})

	it('reads --args from a pipe', async () => {
		const { calls } = await runWith({
			argv: ['call', 'setAgentPaused', '--args', '-', '--org', 'org_2'],
			io: { input: '{"agentId":"a","paused":true}' },
			operations,
			handlers,
		})
		expect(calls[0].args).toEqual({ orgId: 'org_2', agentId: 'a', paused: true })
	})

	it('runs a destructive operation only with --yes or a person who agrees', async () => {
		const argv = ['call', 'revokeInvite', '--invitation-id', 'i']
		const run = (extra: string[], io = {}) =>
			runWith({ argv: [...argv, ...extra], operations, handlers, io })
		const unattended = await run([])
		expect(unattended.exitCode).toBe(EXIT.usage)
		expect(unattended.calls).toEqual([])
		const declined = await run([], { interactive: true })
		expect(declined.exitCode).toBe(EXIT.failed)
		expect(declined.calls).toEqual([])
		expect((await run([], { interactive: true, confirm: async () => true })).calls).toHaveLength(1)
		expect((await run(['--yes'])).calls).toHaveLength(1)
	})

	it('describes an operation, and suggests one for a wrong name', async () => {
		const help = await runWith({ argv: ['call', 'setAgentPaused', '--help'], operations })
		expect(help.stdout()).toContain('--agent-id')
		expect(help.stdout()).toContain('defaults to yours')
		const wrong = await runWith({ argv: ['call', 'invite'], operations })
		expect(wrong.exitCode).toBe(EXIT.usage)
		expect(wrong.stderr()).toContain('Did you mean revokeInvite?')
	})

	it('passes on what the server refused', async () => {
		const { exitCode, stderr } = await runWith({
			argv: ['call', 'setAgentPaused', '--agent-id', 'a', '--paused'],
			operations,
			handlers: {
				setAgentPaused: () => {
					throw new CliError('Agent not found.')
				},
			},
		})
		expect(exitCode).toBe(EXIT.failed)
		expect(stderr()).toBe('hare: Agent not found.')
	})
})
