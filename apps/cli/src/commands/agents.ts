import { integerFlag, parseFlags } from '../args'
import { type Command, listAgents, resolveAgent, textInput, withApi } from '../context'
import { CliError, usageError } from '../errors'
import { dollars, printable, printJson, printTable } from '../output'
import { TimedOutError, UnansweredError, untilAnswered } from '../retry'

export const agents: Command = {
	summary: 'List your agents',
	usage: 'hare agents [--org ID] [--json]',
	run: async (ctx, argv) => {
		const { values } = parseFlags(argv, { org: { type: 'string' } })
		await withApi(ctx, values.server, async (api) => {
			const rows = await listAgents(api, values.org ?? (await api.organizationId()))
			if (values.json) return printJson(ctx.io, rows)
			if (rows.length === 0) return ctx.io.note('No agents yet.')
			printTable(
				ctx.io,
				['NAME', 'STATUS', 'MODEL', 'ID'],
				rows.map((row) => [row.name, row.status, row.modelId ?? '-', row.id]),
			)
		})
	},
}

interface RunResult {
	text: string
	output: unknown
	model: string | null
	answeredBy: string | null
	fallback: boolean
	costMicroUsd: number
}

export const run: Command = {
	summary: 'Give an agent a prompt and print its reply',
	usage: `hare run <agent> [prompt…] [--main] [--key KEY] [--timeout SECONDS] [--org ID] [--json]

  <agent>            An agent's name or id.
  [prompt…]          The prompt. Leave it out, or pass -, to read it from a pipe.
  --main             Run in your own chat with the agent, not a thread of its own.
  --key KEY          Idempotency key: the same key returns the first run's reply, charged once.
  --timeout SECONDS  How long to wait for the reply (default 600).

A lost connection is picked up again, and the run is charged once.

Only the reply goes to stdout: git diff | hare run Reviewer - > review.md`,
	run: async (ctx, argv) => {
		const { values, positionals } = parseFlags(argv, {
			main: { type: 'boolean' },
			key: { type: 'string' },
			timeout: { type: 'string', default: '600' },
			org: { type: 'string' },
		})
		const [agent, ...words] = positionals
		if (!agent) throw usageError('Name an agent to run.', 'hare run <agent> [prompt…]')
		const timeout = integerFlag({ flag: 'timeout', value: values.timeout, min: 1, max: 3_600 })
		const prompt = await textInput(ctx.io, words)
		if (!prompt.trim()) throw usageError('Give the agent a prompt, as arguments or through a pipe.')

		// Always keyed, so a run whose reply was lost on the way can be picked up without paying twice.
		const idempotencyKey = values.key ?? crypto.randomUUID()
		await withApi(ctx, values.server, async (api) => {
			const orgId = values.org ?? (await api.organizationId())
			const agentId = await resolveAgent({ api, orgId, agent })
			const thread = values.main ? 'main' : 'isolated'
			const deadline = Date.now() + timeout * 1_000
			const result = await untilAnswered({
				io: ctx.io,
				deadline,
				call: () =>
					api.call<RunResult>(
						'runAgent',
						{ orgId, agentId, prompt, thread, idempotencyKey },
						{ timeoutMs: Math.max(deadline - Date.now(), 1) },
					),
			}).catch((error: unknown) => {
				if (!(error instanceof UnansweredError)) throw error
				const message =
					error instanceof TimedOutError ? `No reply after ${timeout} seconds.` : error.message
				throw new CliError(`${message} The run may still finish.`, {
					hint: `Repeat the command with --key ${idempotencyKey} to get its reply, charged once.`,
				})
			})
			if (values.json) return printJson(ctx.io, result)
			ctx.io.out(
				printable(ctx.io, result.text || (result.output ? JSON.stringify(result.output) : '')),
			)
			const model = result.answeredBy ?? result.model
			ctx.io.note(
				[dollars(result.costMicroUsd), model, result.fallback && 'fallback model']
					.filter(Boolean)
					.join(' · '),
			)
		})
	},
}
