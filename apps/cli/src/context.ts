import type { CredentialStore } from './credentials'
import { CliError } from './errors'
import type { Io } from './io'
import { HOSTED_SERVER, serverOrigin } from './server-url'
import type { HareApi } from './session'

export interface Context {
	io: Io
	store: CredentialStore
	connect: (options: { store: CredentialStore; origin: string }) => Promise<HareApi>
}

export interface Command {
	summary: string
	usage: string
	run: (ctx: Context, argv: readonly string[]) => Promise<void>
}

/** The server a command talks to: `--server`, then HARE_SERVER, then the last sign-in, then the hosted app. */
export async function resolveServer({ io, store }: Context, flag: string | undefined) {
	return serverOrigin(flag ?? (io.env.HARE_SERVER || (await store.read()).current) ?? HOSTED_SERVER)
}

/** Runs one command against a connected server, and always hangs up. */
export async function withApi<T>(
	ctx: Context,
	server: string | undefined,
	run: (api: HareApi) => Promise<T>,
) {
	const api = await ctx.connect({ store: ctx.store, origin: await resolveServer(ctx, server) })
	try {
		return await run(api)
	} finally {
		await api.close()
	}
}

export interface AgentRow {
	id: string
	name: string
	status: string
	modelId: string | null
}

export async function listAgents(api: HareApi, orgId: string) {
	return (await api.call<{ agents: AgentRow[] }>('listAgents', { orgId })).agents
}

/** An agent by id, or by name when exactly one has it. */
export async function resolveAgent(options: { api: HareApi; orgId: string; agent: string }) {
	const { api, orgId, agent } = options
	if (agent.startsWith('agent_')) return agent
	const agents = await listAgents(api, orgId)
	const exact = agents.filter(({ name }) => name === agent)
	const matches =
		exact.length > 0
			? exact
			: agents.filter(({ name }) => name.toLowerCase() === agent.toLowerCase())
	if (matches.length === 1) return matches[0].id
	if (matches.length === 0) {
		throw new CliError(`No agent is named "${agent}".`, { hint: 'Run `hare agents` to list them.' })
	}
	throw new CliError(`${matches.length} agents are named "${agent}".`, {
		hint: `Use an id: ${matches.map(({ id }) => id).join(', ')}`,
	})
}

/** Text given as arguments, as `-`, or through a pipe. */
export async function textInput(io: Io, words: readonly string[]) {
	if (words.length > 0 && !(words.length === 1 && words[0] === '-')) return words.join(' ')
	return ((await io.readInput()) ?? '').trimEnd()
}
