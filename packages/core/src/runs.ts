// Non-chat agent run operation (`POST /orgs/:orgId/agents/:agentId/runs`).
// Reuses the spend gate with origin `'api'` (obeys daily caps, credit balance, and suspension)
// before invoking the configured agent runner.
import { evaluateSpendGate, loadAgentTurn, type RefusalCode } from '@hare/data'
import { byokProviderOf, parseDefinition } from '@hare/definition'
import {
	effectiveEventCeilingUsd,
	estimateToMicroUsd,
	MAX_ATTACHMENTS_PER_MESSAGE,
} from '@hare/kit'
import { z } from 'zod'
import { byokProvidersForOrg } from './byok-models'
import { defineOperation, OperationError, type OperationErrorStatus } from './operation'

export const RunAgentFileInput = z.object({
	url: z.string().url().max(2_048),
	mediaType: z.string().min(1).max(128),
	filename: z.string().min(1).max(255).optional(),
})

export const RunAgentBodyInput = z.object({
	prompt: z.string().max(32_000).optional().default(''),
	files: z.array(RunAgentFileInput).max(MAX_ATTACHMENTS_PER_MESSAGE).optional(),
	thread: z.enum(['isolated', 'main']).optional().default('isolated'),
	idempotencyKey: z.string().min(1).max(128).optional(),
})

export const RunAgentInput = RunAgentBodyInput.extend({
	agentId: z.string().min(1),
})

export const RunAgentOutput = z.object({
	requestId: z.string(),
	status: z.string(),
	text: z.string(),
	output: z.unknown().nullable(),
	model: z.string().nullable(),
	answeredBy: z.string().nullable(),
	fallback: z.boolean(),
	costMicroUsd: z.number().int().nonnegative(),
})

export type RunAgentResult = z.infer<typeof RunAgentOutput>

export const REFUSAL_STATUS: Record<RefusalCode, OperationErrorStatus> = {
	no_balance: 'PAYMENT_REQUIRED',
	org_cap: 'TOO_MANY_REQUESTS',
	agent_cap: 'TOO_MANY_REQUESTS',
	org_suspended: 'FORBIDDEN',
	agent_suspended: 'FORBIDDEN',
}

export const runAgentOp = defineOperation({
	name: 'runAgent',
	summary: 'Run one non-chat turn on an agent and return its result',
	permission: { kind: 'org' },
	mutates: true,
	http: { method: 'POST', path: '/orgs/:orgId/agents/:agentId/runs' },
	input: RunAgentInput,
	output: RunAgentOutput,
	run: async (ctx, input) => {
		const org = ctx.org
		if (!org) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
		if (!input.prompt.trim() && (!input.files || input.files.length === 0)) {
			throw new OperationError('BAD_REQUEST', 'Provide a prompt or at least one file attachment.')
		}

		const row = await loadAgentTurn(ctx.db, input.agentId)
		if (!row || row.organizationId !== org.id) {
			throw new OperationError('NOT_FOUND', 'Agent not found.')
		}
		if (row.blocked) {
			throw new OperationError('FORBIDDEN', row.blocked.message)
		}
		if (!row.versionId || row.versionNumber === null) {
			throw new OperationError('BAD_REQUEST', 'This agent has no saved version.')
		}

		// A keyed run may be a retry whose first attempt spent the balance. The agent replays its result, and
		// gates it itself (with the same refusals) when it has not run yet, so skip definition parsing and
		// spend-gate D1 reads when an idempotency key is provided.
		if (!input.idempotencyKey) {
			const def = parseDefinition(row.definition)
			// A model on the org's own provider key or gateway is not billed, so the run is not gated on spend.
			const provider = byokProviderOf(def.model.id)
			const unbilled =
				provider !== null &&
				(await byokProvidersForOrg(ctx.db, org.id)).activeProviders.has(provider)
			const decision = await evaluateSpendGate(ctx.db, {
				unbilled,
				orgId: org.id,
				agentId: row.agentId,
				agentCapMicroUsd: estimateToMicroUsd(def.limits.dailyCapUsd),
				capMode: def.limits.capMode,
				eventCeilingMicroUsd: estimateToMicroUsd(effectiveEventCeilingUsd(def.limits)),
				origin: 'api',
				mode: ctx.mode,
				...(ctx.now ? { now: ctx.now() } : {}),
			})
			if (decision.action === 'refuse') {
				throw new OperationError(REFUSAL_STATUS[decision.refusal.code], decision.refusal.message)
			}
		}

		if (!ctx.runAgent) {
			throw new OperationError('BAD_REQUEST', 'Agent runner is not configured.')
		}

		return ctx.runAgent({
			orgId: org.id,
			agentId: row.agentId,
			userId: ctx.principal.user.id,
			prompt: input.prompt,
			...(input.files && input.files.length > 0 ? { files: input.files } : {}),
			thread: input.thread,
			...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
		})
	},
})
