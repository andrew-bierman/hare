// hare-web's hourly job finishes an account deletion someone asked for.
import { applyD1Migrations } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { createDb, recordAccountDeletion } from '@hare/data'
import { user } from '@hare/data/auth-schema'
import { accountDeletions } from '@hare/data/schema'
import { eq } from 'drizzle-orm'
import { beforeAll, expect, it } from 'vitest'
import worker from '../src/server'
import { signUp } from './helpers'

const db = createDb(env.DB)

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS))

it("deletes a recorded account from the Worker's scheduled handler", async () => {
	const { user: asked } = await signUp('asked@example.com')
	const { user: other } = await signUp('other@example.com')
	await recordAccountDeletion(db, asked.id)

	await worker.scheduled()

	expect(await db.select().from(user).where(eq(user.id, asked.id))).toEqual([])
	expect(await db.select().from(user).where(eq(user.id, other.id))).toHaveLength(1)
	expect(await db.select().from(accountDeletions)).toEqual([])
})
