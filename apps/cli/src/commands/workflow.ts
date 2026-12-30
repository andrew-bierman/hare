import { parseFlags } from '../args'
import { type Command, type Context, resolveAgent, textInput, withApi } from '../context'
import { CliError, usageError } from '../errors'
import { dollars, printable, printJson, printTable } from '../output'
import { UnansweredError, untilAnswered } from '../retry'
import type { HareApi } from '../session'

interface RunSummary {
	runId: string
	workflow: string
	status: string
	error: string | null
	costMicroUsd: number
	createdAt: number
}
interface RunView extends RunSummary {
	steps: Array<{
		id: string
		type: string
		status: string
		text: string | null
		error: string | null
	}>
}

/** Statuses a run can still leave. A run also reads `waiting` while it sleeps. */
const ACTIVE = new Set(['queued', 'running', 'waiting'])
const POLL_FIRST_MS = 2_000
const POLL_LAST_MS = 10_000

const USAGE = `hare workflow start <agent> <workflow> [input…] [--wait] [--key KEY]
hare workflow list <agent>
hare workflow show <agent> <run> [--wait]
hare workflow approve <agent> <run> <step> [--reason TEXT]
hare workflow reject <agent> <run> <step> [--reason TEXT]
hare workflow cancel <agent> <run>

  [input…]   The workflow's input. Pass - to read it from a pipe.
  --wait     Follow the run until it ends or needs an approval. Fails unless it completes.
             A lost connection is picked up again.
  --key KEY  Idempotency key: the same key returns the run it first started.

Every form takes --org ID and --json.`

const waitingStep = (run: RunView) =>
	run.steps.find((step) => step.type === 'approval' && step.status === 'waiting')

function printRun(ctx: Context, run: RunView) {
	const { io } = ctx
	io.out(
		printable(io, `${run.workflow} ${run.runId}: ${run.status} (${dollars(run.costMicroUsd)})`),
	)
	printTable(
		io,
		['STEP', 'TYPE', 'STATUS'],
		run.steps.map((step) => [step.id, step.type, step.status]),
	)
	for (const step of run.steps) {
		const text = step.error ?? step.text
		if (text) io.out(printable(io, `\n${step.id}:\n${text}`))
	}
}

/** Follows a run until it ends or needs a person, noting each step as it changes. */
async function follow(options: {
	ctx: Context
	api: HareApi
	args: Record<string, string>
	run: RunView
}) {
	const { ctx, api, args } = options
	let { run } = options
	const seen = new Map<string, string>()
	for (let delay = POLL_FIRST_MS; ; delay = Math.min(delay * 1.5, POLL_LAST_MS)) {
		for (const step of run.steps) {
			if (seen.get(step.id) === step.status || step.status === 'pending') continue
			seen.set(step.id, step.status)
			ctx.io.note(printable(ctx.io, `${step.id}: ${step.status}`))
		}
		if (!ACTIVE.has(run.status) || waitingStep(run)) return run
		await ctx.io.sleep(delay)
		const { runId } = run
		run = await untilAnswered({
			io: ctx.io,
			call: () => api.call<RunView>('getWorkflowRun', { ...args, runId }),
		}).catch((error: unknown) => {
			if (!(error instanceof UnansweredError)) throw error
			throw new CliError(`${error.message} The run goes on without this command.`, {
				hint: `Follow it again with \`hare workflow show ${args.agentId} ${runId} --wait\`.`,
			})
		})
	}
}

type Verb = (options: {
	ctx: Context
	api: HareApi
	/** The organization and agent, for every operation. */
	args: { orgId: string; agentId: string }
	rest: string[]
	flags: { key?: string; reason?: string }
}) => Promise<RunView | RunSummary[]>

const VERBS: Record<string, { operands: string[]; more?: boolean; run: Verb }> = {
	start: {
		operands: ['workflow'],
		more: true,
		run: async ({ ctx, api, args, rest: [workflow, ...words], flags }) => {
			// No input is a valid input, so only `-` reads the pipe.
			const input = words.length > 0 ? await textInput(ctx.io, words) : ''
			const idempotencyKey = flags.key ?? crypto.randomUUID()
			return untilAnswered({
				io: ctx.io,
				call: () =>
					api.call<RunView>('startWorkflowRun', { ...args, workflow, input, idempotencyKey }),
			}).catch((error: unknown) => {
				if (!(error instanceof UnansweredError)) throw error
				throw new CliError(`${error.message} The run may have started.`, {
					hint: `Repeat the command with --key ${idempotencyKey} to get that run, not a second one.`,
				})
			})
		},
	},
	list: {
		operands: [],
		run: async ({ api, args }) =>
			(await api.call<{ runs: RunSummary[] }>('listWorkflowRuns', args)).runs,
	},
	show: {
		operands: ['run'],
		run: ({ api, args, rest: [runId] }) => api.call<RunView>('getWorkflowRun', { ...args, runId }),
	},
	approve: { operands: ['run', 'step'], run: decide(true) },
	reject: { operands: ['run', 'step'], run: decide(false) },
	cancel: {
		operands: ['run'],
		run: ({ api, args, rest: [runId] }) =>
			api.call<RunView>('cancelWorkflowRun', { ...args, runId }),
	},
}

function decide(approved: boolean): Verb {
	return ({ api, args, rest: [runId, stepId], flags: { reason } }) =>
		api.call<RunView>('decideWorkflowApproval', {
			...args,
			runId,
			stepId,
			approved,
			...(reason === undefined ? {} : { reason }),
		})
}

export const workflow: Command = {
	summary: 'Start, follow, approve and cancel workflow runs',
	usage: USAGE,
	run: async (ctx, argv) => {
		const { values, positionals } = parseFlags(argv, {
			wait: { type: 'boolean' },
			key: { type: 'string' },
			reason: { type: 'string' },
			org: { type: 'string' },
		})
		const [name = '', agent, ...rest] = positionals
		const verb = Object.hasOwn(VERBS, name) ? VERBS[name] : undefined
		if (!verb) throw usageError('Say what to do with the workflow.', 'See `hare workflow --help`.')
		if (
			!agent ||
			rest.length < verb.operands.length ||
			(!verb.more && rest.length > verb.operands.length)
		) {
			throw usageError(
				`hare workflow ${name} takes ${['agent', ...verb.operands].map((word) => `<${word}>`).join(' ')}.`,
			)
		}
		await withApi(ctx, values.server, async (api) => {
			const orgId = values.org ?? (await api.organizationId())
			const args = { orgId, agentId: await resolveAgent({ api, orgId, agent }) }
			let result = await verb.run({ ctx, api, args, rest, flags: values })
			if (Array.isArray(result)) {
				if (values.json) return printJson(ctx.io, result)
				if (result.length === 0) return ctx.io.note('No runs yet.')
				return printTable(
					ctx.io,
					['RUN', 'WORKFLOW', 'STATUS', 'STARTED', 'COST'],
					result.map((run) => [
						run.runId,
						run.workflow,
						run.status,
						new Date(run.createdAt).toISOString(),
						dollars(run.costMicroUsd),
					]),
				)
			}
			if (values.wait) result = await follow({ ctx, api, args, run: result })
			if (values.json) printJson(ctx.io, result)
			else printRun(ctx, result)
			const step = waitingStep(result)
			const hint =
				step && `Run \`hare workflow approve ${args.agentId} ${result.runId} ${step.id}\`.`
			if (values.wait && result.status !== 'completed') {
				throw new CliError(
					step ? `The run is waiting for approval of ${step.id}.` : `The run is ${result.status}.`,
					{ hint },
				)
			}
			if (hint) ctx.io.note(hint)
		})
	},
}
