// Seeds signed-in members straight into the local D1 that `vite dev` uses under HARE_E2E, through Better
// Auth's own adapter (so the user hooks create the personal org, membership and billing row) and its
// cookie signer. Test-only: Playwright runs it from Node; nothing here is bundled into a Worker.
//
// Everything is seeded once, in global setup, before any test drives the server: a seeding proxy is its
// own workerd over the same SQLite files, and seeding while the dev server wrote hit SQLITE_BUSY (`seedAll`
// retries it). Tests then claim members from the pool.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createDb, grant, refreshCatalog } from '@hare/data'
import {
	agentRuns,
	agentRunTools,
	agents,
	agentVersions,
	agentWebhookEndpoints,
} from '@hare/data/schema'
import { parseCatalog, parseVoiceCatalog } from '@hare/kit'
import { offeredTemplates, resolve } from '@hare/templates'
import { makeSignature } from 'better-auth/crypto'
import { getPlatformProxy } from 'wrangler'
import fixture from '../../../packages/kit/test/fixtures/workers-ai-models.json' with { type: 'json' }
import { createAuth } from '../src/lib/auth'

/** Where `vite dev` keeps local state under HARE_E2E (vite.config.ts). */
const E2E_STATE = '.wrangler/e2e'
const POOL = `${E2E_STATE}/members.json`
const CLAIMS = `${E2E_STATE}/claims`
/** Members a run may claim: every test in both projects, retries and invitees, with room to spare. */
const POOL_SIZE = 320
/** How many agents the crowded member's org holds, for the long-list scroll check. */
export const CROWDED_AGENTS = 30

type FixtureEntry = { task?: { name?: string } }
const byTask = (task: string) =>
	(fixture as FixtureEntry[]).filter((entry) => entry.task?.name === task)

export interface Member {
	user: { id: string; name: string; email: string }
	orgId: string
	cookie: { name: string; value: string; url: string }
}

/** Whether SQLite refused a write because another connection got there first, anywhere down the chain. */
function isBusy(error: unknown): boolean {
	if (!(error instanceof Error)) return false
	return error.message.includes('SQLITE_BUSY') || isBusy(error.cause)
}

/**
 * Seeds the catalog, the member pool and the crowded member. Runs once, before the tests.
 *
 * The dev server can still write while this runs (a second run over kept state, as the landing one is in
 * CI), and SQLite then refuses a write here with SQLITE_BUSY_SNAPSHOT, which only starting again clears.
 * Starting again is safe: every member is new, and the pool file names only the last attempt's.
 */
export async function seedAll() {
	for (let attempt = 1; ; attempt++) {
		try {
			return await seedOnce()
		} catch (error) {
			if (attempt === 5 || !isBusy(error)) throw error
			await new Promise((resolve) => setTimeout(resolve, attempt * 1_000))
		}
	}
}

async function seedOnce() {
	// The same wrangler.jsonc and .dev.vars as the dev server, so the auth secret and URL match.
	const { env, dispose } = await getPlatformProxy<Cloudflare.Env>({
		configPath: 'wrangler.jsonc',
		// wrangler and the Vite plugin keep state under <path>/v3; getPlatformProxy takes that folder itself.
		persist: { path: `${E2E_STATE}/v3` },
		remoteBindings: false,
	})
	try {
		const db = createDb(env.DB)
		// The catalog the hourly cron writes from Workers AI, from the fixture hare's unit tests use.
		await refreshCatalog(db, {
			models: parseCatalog(byTask('Text Generation')),
			tts: parseVoiceCatalog(byTask('Text-to-Speech')),
			stt: parseVoiceCatalog(byTask('Automatic Speech Recognition')),
		})
		const members: Member[] = []
		for (let i = 0; i < POOL_SIZE; i++) members.push(await seedMember(env))
		const crowded = await seedMember(env, 'Crowded Member')
		await seedAgents(env, crowded, CROWDED_AGENTS)
		const busy = await seedMember(env, 'Busy Member')
		await seedRuns(env, busy, await seedAgents(env, busy, 3))
		const admin = await seedMember(env, 'Admin Member', true)
		// Every member is new, so claims left by an earlier run are stale.
		await rm(CLAIMS, { recursive: true, force: true })
		await mkdir(CLAIMS, { recursive: true })
		await writeFile(POOL, JSON.stringify({ members, crowded, busy, admin }))
	} finally {
		await dispose()
	}
}

/** A member with a personal org holding $10 of credit, and their signed session cookie. */
async function seedMember(
	env: Cloudflare.Env,
	name = 'E2E Member',
	asPlatformAdmin = false,
): Promise<Member> {
	const auth = createAuth(env)
	const ctx = await auth.$context
	const email = `e2e-${crypto.randomUUID()}@hare.test`
	const user = await ctx.internalAdapter.createUser(
		{ email, name, emailVerified: true },
		{ method: 'email-password' },
	)
	if (asPlatformAdmin) {
		await env.DB.prepare('UPDATE user SET role = ? WHERE id = ?').bind('admin', user.id).run()
	}
	const session = await ctx.internalAdapter.createSession(user.id)
	// The session hook sets the org plugin's field, which the core session type doesn't list.
	const { activeOrganizationId: orgId } = session as typeof session & {
		activeOrganizationId: string
	}
	// An org with no credit is refused a connect token, so chat would never connect.
	await grant(createDb(env.DB), {
		orgId,
		ref: `grant:${crypto.randomUUID()}`,
		microUsd: 10_000_000,
	})
	const signed = `${session.token}.${await makeSignature(session.token, ctx.secret)}`
	return {
		user: { id: user.id, name: user.name, email: user.email },
		orgId,
		cookie: {
			name: ctx.authCookies.sessionToken.name,
			value: signed,
			url: env.BETTER_AUTH_URL ?? 'http://localhost:5173',
		},
	}
}

/** `count` agents from the first offered template, written as `createOrgAgent` writes them. */
async function seedAgents(env: Cloudflare.Env, member: Member, count: number) {
	const template = offeredTemplates()[0]
	const db = createDb(env.DB)
	const ids = Array.from({ length: count }, () => `agent_${crypto.randomUUID()}`)
	await db.batch(
		ids
			.map((agentId, i) => {
				const name = `Seeded agent ${i + 1}`
				const versionId = `agv_${crypto.randomUUID()}`
				return [
					db.insert(agents).values({
						id: agentId,
						organizationId: member.orgId,
						name,
						templateId: template.id,
						templateVersion: template.version,
						activeVersionId: versionId,
						createdBy: member.user.id,
					}),
					db.insert(agentVersions).values({
						id: versionId,
						agentId,
						number: 1,
						definition: resolve(template, { name }),
						createdBy: member.user.id,
					}),
				] as const
			})
			.flat() as [never, ...never[]],
	)
	return ids
}

/** A week of runs for the member's agents: one still going, one failed, two with tools, and a webhook. */
async function seedRuns(env: Cloudflare.Env, member: Member, agentIds: string[]) {
	const [first, second, third] = agentIds as [string, string, string]
	const db = createDb(env.DB)
	const now = Date.now()
	const run = (
		agentId: string,
		minutesAgo: number,
		seconds: number | null,
		rest: Partial<typeof agentRuns.$inferInsert> = {},
	) => {
		const startedAt = new Date(now - minutesAgo * 60_000)
		const endedAt = seconds === null ? null : new Date(startedAt.getTime() + seconds * 1_000)
		return {
			id: `${agentId}:${crypto.randomUUID()}`,
			organizationId: member.orgId,
			agentId,
			trigger: 'chat' as const,
			status: endedAt ? ('completed' as const) : ('running' as const),
			model: '@cf/zai-org/glm-4.7-flash',
			startedAt,
			endedAt,
			updatedAt: endedAt ?? new Date(now),
			inputTokens: 1_800,
			outputTokens: 420,
			...rest,
		}
	}
	const tools = run(first, 45, 38, { toolCalls: 6, toolFailures: 1 })
	const runs = [
		run(first, 1, null, { toolCalls: 2 }),
		tools,
		run(second, 90, 4, { trigger: 'webhook', status: 'error', outputTokens: 0 }),
		...[1, 2, 3, 4, 5].map((days) =>
			run(third, days * 1_440, 12, { trigger: 'schedule', inputTokens: days * 9_000 }),
		),
	]
	for (const values of runs) await db.insert(agentRuns).values(values)
	await db.insert(agentRunTools).values([
		{ runId: tools.id, tool: 'web_search', calls: 2 },
		{ runId: tools.id, server: 'github', tool: 'search_issues', calls: 4, failures: 1 },
	])
	await db.insert(agentWebhookEndpoints).values({
		id: crypto.randomUUID(),
		agentId: second,
		organizationId: member.orgId,
		targetUserId: member.user.id,
		secretCiphertext: 'unused',
		secretIv: 'unused',
		lastReceivedAt: new Date(now - 90 * 60_000),
		lastStatus: 'accepted',
	})
}

async function readPool() {
	return JSON.parse(await readFile(POOL, 'utf8')) as {
		members: Member[]
		crowded: Member
		busy: Member
		admin: Member
	}
}

/** The next unclaimed pool member; mkdir makes the claim atomic across Playwright workers. */
export async function claimMember(): Promise<Member> {
	const { members } = await readPool()
	for (const [i, member] of members.entries()) {
		try {
			await mkdir(`${CLAIMS}/${i}`)
			return member
		} catch {
			// Claimed by another test: try the next one.
		}
	}
	throw new Error(
		`All ${members.length} seeded members are claimed; raise POOL_SIZE in e2e/seed.ts`,
	)
}

/** A member with platform admin role, for the admin console. */
export async function adminMember() {
	return (await readPool()).admin
}

/** The member whose org already holds CROWDED_AGENTS agents. */
export async function crowdedMember() {
	return (await readPool()).crowded
}

/** The member whose agents have a week of runs, one of them still going. */
export async function busyMember() {
	return (await readPool()).busy
}
