// Seeds signed-in members straight into the local D1 that `vite dev` uses under HARE_E2E, through Better
// Auth's own adapter (so the user hooks create the personal org, membership and billing row) and its
// cookie signer. Test-only: Playwright runs it from Node; nothing here is bundled into a Worker.
//
// Everything is seeded once, in global setup, before any test drives the server: a seeding proxy is its
// own workerd over the same SQLite files, and seeding while the dev server wrote hit SQLITE_BUSY. Tests
// then claim members from the pool.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createDb, grant, refreshCatalog } from '@hare/data'
import { agents, agentVersions } from '@hare/data/schema'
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
const POOL_SIZE = 120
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

/** Seeds the catalog, the member pool and the crowded member. Runs once, before the tests. */
export async function seedAll() {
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
		const admin = await seedMember(env, 'Admin Member', true)
		// Every member is new, so claims left by an earlier run are stale.
		await rm(CLAIMS, { recursive: true, force: true })
		await mkdir(CLAIMS, { recursive: true })
		await writeFile(POOL, JSON.stringify({ members, crowded, admin }))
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
	await db.batch(
		Array.from({ length: count }, (_, i) => {
			const name = `Seeded agent ${i + 1}`
			const agentId = `agent_${crypto.randomUUID()}`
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
		}).flat() as [never, ...never[]],
	)
}

async function readPool() {
	return JSON.parse(await readFile(POOL, 'utf8')) as {
		members: Member[]
		crowded: Member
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
