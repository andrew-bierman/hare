import { env } from 'cloudflare:workers'
import { archiveStaleAgentSkills, createDb, getAgentSkill } from '@hare/data'
import { connectInstanceName } from '@hare/data/connect'
import { REDACTED, SKILL_ARCHIVE_AFTER_MS } from '@hare/kit'
import { getAgentByName } from 'agents'
import { describe, expect, it } from 'vitest'
import { ask, call, connect, definition, seedAgent, sendChat, streamedText } from './helpers'
import { STUB_REPLY, TOOL_CALL_PREFIX, WEB_SEARCH_LOOP_WORD } from './stub'
import type { HareChat as TestHareChat } from './worker'

const agent = (agentId: string) =>
	getAgentByName(
		env.HareChat as unknown as DurableObjectNamespace<TestHareChat>,
		connectInstanceName(agentId, 'user-1'),
	)

describe('Tool-result persistence (`read_tool_output`), subrequest budget, and `/slug` skills without Code Mode', () => {
	it('spills large tool outputs to DO SQLite and reads slices in later turns with workspace & codeExecution disabled', async () => {
		const agentId = await seedAgent(
			definition({
				tools: {
					workspace: false,
					codeExecution: false,
					maxResultChars: 500,
				},
			}),
		)

		// Turn 1: `big_lines_tool` overflows maxResultChars; model sees bounded preview + handle.
		const preview = await ask(agentId, `${TOOL_CALL_PREFIX}big_lines_tool:{}`)
		expect(preview.length).toBeLessThanOrEqual(500)
		expect(preview).toMatch(/\[truncated \d+ chars\]/)
		const handleMatch = /saved as (to_[a-f0-9]{12})/.exec(preview)
		expect(handleMatch?.[1]).toBeTruthy()
		const handle = handleMatch![1]!
		expect(preview).toContain('read_tool_output')

		// Turn 2: model reads a 1-based line range from DO SQLite via `read_tool_output` (no Code Mode).
		const lineRangeReply = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}read_tool_output:${JSON.stringify({ id: handle, startLine: 40, endLine: 42 })}`,
			),
		) as {
			id: string
			mode: string
			startLine: number
			endLine: number
			totalLines: number
			content: string
			hasMore: boolean
		}
		expect(lineRangeReply.id).toBe(handle)
		expect(lineRangeReply.mode).toBe('lines')
		expect(lineRangeReply.startLine).toBe(40)
		expect(lineRangeReply.endLine).toBe(42)
		expect(lineRangeReply.totalLines).toBe(60)
		expect(lineRangeReply.hasMore).toBe(true)
		expect(lineRangeReply.content).toContain('line-41: payload-item-41 NEEDLE_TOKEN')
		// Secrets were scrubbed BEFORE persistence in DO SQLite.
		expect(lineRangeReply.content).toContain(REDACTED)
		expect(lineRangeReply.content).not.toContain('sk-proj-1234567890')

		// Turn 3: substring query + char offset pagination also work cleanly.
		const queryReply = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}read_tool_output:${JSON.stringify({ id: handle, query: 'NEEDLE_TOKEN' })}`,
			),
		) as { mode: string; matchCount: number; content: string }
		expect(queryReply.mode).toBe('search')
		expect(queryReply.matchCount).toBe(1)
		expect(queryReply.content).toContain('41: line-41:')

		const offsetReply = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}read_tool_output:${JSON.stringify({ id: handle, offset: 0, limit: 120 })}`,
			),
		) as {
			mode: string
			startOffset: number
			endOffset: number
			nextOffset: number
			hasMore: boolean
			content: string
		}
		expect(offsetReply.mode).toBe('chars')
		expect(offsetReply.startOffset).toBe(0)
		expect(offsetReply.endOffset).toBe(120)
		expect(offsetReply.nextOffset).toBe(120)
		expect(offsetReply.hasMore).toBe(true)
		expect(offsetReply.content).toContain('line-01: payload-item-1')

		// Callable endpoint also serves the same slice to authenticated clients.
		const { ws } = await connect(agentId)
		const callableSlice = await call<{ id: string; content: string }>(ws, 'readToolOutput', [
			{ id: handle, startLine: 59, endLine: 60 },
		])
		expect(callableSlice.id).toBe(handle)
		expect(callableSlice.content).toContain('line-60: payload-item-60')
		ws.close()
	})

	it('guards outbound subrequests with reserved headroom and winds down gracefully to a final reply', async () => {
		const agentId = await seedAgent(
			definition({
				loop: { maxSteps: 10 },
				tools: {
					toolSearch: false,
					webSearch: true,
					workspace: false,
					codeExecution: false,
				},
			}),
		)
		const stub = await agent(agentId)
		// Total limit 6 with 2 reserved => regular outbound ceiling is 4 (1 LLM + 2 web_search + 1 LLM = 4).
		await stub.configureSubrequestBudgetForTest({ limit: 6, reserve: 2 })
		try {
			const { ws, frames } = await connect(agentId)
			const { request } = sendChat(ws, WEB_SEARCH_LOOP_WORD)
			const reply = await streamedText(frames, request)
			ws.close()

			// The turn finishes cleanly with a text answer instead of failing or hitting maxSteps=10.
			expect(reply).toBe(STUB_REPLY.join(''))
			const requests = await stub.streamRequestsForTest()
			expect(requests.length).toBeLessThan(10)
			expect(requests.at(-1)?.toolChoiceType).toBe('none')
			expect(requests.at(-1)?.tools).toEqual([])
			expect(requests.at(-1)?.lastMessage.text).toContain('outbound subrequest budget')

			const snapshot = await stub.lastTurnBudgetForTest()
			expect(snapshot).not.toBeNull()
			expect(snapshot!.exhausted).toBe(true)
			expect(snapshot!.used).toBeLessThanOrEqual(6)
			expect(snapshot!.used).toBeGreaterThan(4)
			expect(snapshot!.byKind.web_search).toBeGreaterThanOrEqual(2)
			expect(snapshot!.byKind.llm).toBeGreaterThanOrEqual(2)
		} finally {
			await stub.configureSubrequestBudgetForTest(null)
		}
	})

	it('supports save_skill, concise system prompt listing, /slug invocation, lastUsedAt tracking, archive_skill, and 90-day auto-archival natively', async () => {
		const agentId = await seedAgent(
			definition({
				tools: {
					workspace: false,
					codeExecution: false,
				},
			}),
		)
		const stub = await agent(agentId)
		const db = createDb(env.DB)

		// Initially no saved skills are injected into the system prompt.
		await ask(agentId, 'hello before skills')
		expect((await stub.lastTurnToolsForTest()).system).not.toContain('## Saved skills')

		// 1. Agent authors a reusable markdown skill via `save_skill` (no Code Mode / Workspace).
		const saved = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}save_skill:${JSON.stringify({
					slug: 'triage-bug',
					title: 'Triage Bug',
					description: 'Collect repro steps, scope impact, and propose next actions.',
					body: '1. Confirm reproduction steps.\n2. Check blast radius.\n3. Propose smallest fix.',
				})}`,
			),
		) as { slug: string; command: string; created: boolean; status: string }
		expect(saved).toMatchObject({
			slug: 'triage-bug',
			command: '/triage-bug',
			created: true,
			status: 'active',
		})

		// 2. Next turn lists the skill concisely in the system prompt (metadata only, not the full body).
		await ask(agentId, 'what can you do?')
		const systemWithSkill = (await stub.lastTurnToolsForTest()).system
		expect(systemWithSkill).toContain('## Saved skills')
		expect(systemWithSkill).toContain('`/triage-bug` (Triage Bug): Collect repro steps')
		expect(systemWithSkill).not.toContain('Confirm reproduction steps.')

		// 3. Invoking `/triage-bug login returns 500` expands the full markdown into the model's turn prompt
		//    and records `lastUsedAt`, while keeping stored chat history clean.
		const beforeRequests = (await stub.streamRequestsForTest()).length
		await ask(agentId, '/triage-bug login returns 500')
		const requestsAfterInvoke = await stub.streamRequestsForTest()
		const invokedPrompt = requestsAfterInvoke[beforeRequests]?.lastMessage.text ?? ''
		expect(invokedPrompt).toContain('<invoked_skill slug="triage-bug" title="Triage Bug">')
		expect(invokedPrompt).toContain('1. Confirm reproduction steps.')
		expect(invokedPrompt).toContain('User request for /triage-bug: login returns 500')

		const storedAfterInvoke = await getAgentSkill(db, { agentId, slug: 'triage-bug' })
		expect(storedAfterInvoke?.lastUsedAt).not.toBeNull()

		// Stored thread history preserves the user's original `/triage-bug ...` message verbatim.
		const { ws } = await connect(agentId)
		const page = await call<{ messages: Array<{ role: string; parts: Array<{ text?: string }> }> }>(
			ws,
			'getHistoryPage',
		)
		ws.close()
		const userTexts = page.messages
			.filter((m) => m.role === 'user')
			.map((m) => m.parts.map((p) => p.text ?? '').join(''))
		expect(userTexts).toContain('/triage-bug login returns 500')
		expect(userTexts.some((t) => t.includes('<invoked_skill'))).toBe(false)

		// 4. `list_skills` lists saved skills and reads a skill body by slug.
		const listed = JSON.parse(await ask(agentId, `${TOOL_CALL_PREFIX}list_skills:{}`)) as {
			skills: Array<{ slug: string; command: string }>
		}
		expect(listed.skills).toEqual([
			expect.objectContaining({ slug: 'triage-bug', command: '/triage-bug' }),
		])

		const detail = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}list_skills:${JSON.stringify({ slug: 'triage-bug' })}`,
			),
		) as { found: boolean; skill: { slug: string; body: string } }
		expect(detail.found).toBe(true)
		expect(detail.skill.body).toContain('Check blast radius.')

		// 5. `archive_skill` removes the skill from the prompt and stops `/slug` expansion.
		const archived = JSON.parse(
			await ask(
				agentId,
				`${TOOL_CALL_PREFIX}archive_skill:${JSON.stringify({ slug: 'triage-bug' })}`,
			),
		) as { archived: boolean; slug: string }
		expect(archived).toMatchObject({ archived: true, slug: 'triage-bug' })

		const beforeArchivedInvoke = (await stub.streamRequestsForTest()).length
		await ask(agentId, '/triage-bug should not expand now')
		expect((await stub.lastTurnToolsForTest()).system).not.toContain('/triage-bug')
		const archivedPrompt = (await stub.streamRequestsForTest())[beforeArchivedInvoke]?.lastMessage
			.text
		expect(archivedPrompt).toBe('/triage-bug should not expand now')

		// 6. 90-day inactivity archival excludes and archives stale skills automatically.
		await ask(
			agentId,
			`${TOOL_CALL_PREFIX}save_skill:${JSON.stringify({
				slug: 'old-workflow',
				title: 'Old Workflow',
				description: 'Stale workflow.',
				body: 'Step 1',
			})}`,
		)
		const staleTimestamp = Date.now() - SKILL_ARCHIVE_AFTER_MS - 24 * 60 * 60 * 1000
		await env.DB.prepare(
			'update agent_skills set updated_at = ?, last_used_at = ? where agent_id = ? and slug = ?',
		)
			.bind(staleTimestamp, staleTimestamp, agentId, 'old-workflow')
			.run()

		const swept = await archiveStaleAgentSkills(db, Date.now(), { agentId })
		expect(swept.archivedSlugs).toContain('old-workflow')
		expect((await getAgentSkill(db, { agentId, slug: 'old-workflow' }))?.status).toBe('archived')
		await ask(agentId, 'hello after 90 day archival')
		expect((await stub.lastTurnToolsForTest()).system).not.toContain('/old-workflow')
	})
})
