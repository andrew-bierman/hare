import type { Db } from '@hare/data'
import { describe, expect, it, vi } from 'vitest'
import type { Principal } from '../src/operation'
import { archiveAgentSkillOp, saveAgentSkillOp } from '../src/skills'

function makePrincipal(): Principal {
	return {
		user: { id: 'user-1', name: 'Andrew', email: 'a@hare.test', image: null },
		isPlatformAdmin: () => Promise.resolve(false),
	}
}

describe('skills operations fail-fast slug validation', () => {
	it('rejects malformed slugs in saveAgentSkillOp and archiveAgentSkillOp without querying D1', async () => {
		const selectMock = vi.fn()
		const db = { select: selectMock } as unknown as Db
		const ctx = {
			db,
			principal: makePrincipal(),
			org: { id: 'org-1', role: 'owner' as const },
		}

		await expect(
			saveAgentSkillOp.run(ctx, {
				agentId: 'agent-1',
				slug: '123-bad!',
				title: 'Title',
				description: 'Desc',
				body: 'Body',
			}),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })

		await expect(
			archiveAgentSkillOp.run(ctx, {
				agentId: 'agent-1',
				slug: '123-bad!',
			}),
		).rejects.toMatchObject({ status: 'BAD_REQUEST' })

		expect(selectMock).not.toHaveBeenCalled()
	})
})
