import {
	catalogPrices,
	charge,
	type createDb,
	evaluateSpendGate,
	getOrgProviderKeyForRequest,
	getOrgProviderKeysForRequest,
	loadAgentTurn,
	type Meter,
	markupBps,
	type SpendGateDecision,
} from '@hare/data'
import { parseDefinition } from '@hare/definition'
import {
	baseMicroUsd,
	chargeMicroUsd,
	type ExactCost,
	effectiveEventCeilingUsd,
	estimateToMicroUsd,
	exactCost,
	parseHareMode,
	type TurnOrigin,
} from '@hare/kit'
import { ByokError, type ByokLeg, byokProviderOf, resolveByokLeg } from './byok'
import { type Loaded, voiceRate } from './hare-chat-helpers'
import type { SubAgentIdentity } from './hare-chat-subagent-helpers'

type HareDb = ReturnType<typeof createDb>
type ByokProvider = NonNullable<ReturnType<typeof byokProviderOf>>

export type ByokLegResult = { ok: true; leg: ByokLeg } | { ok: false; error: ByokError }

export interface LedgerChargeInput {
	meter: Meter
	ref: string
	cost: ExactCost
	billing: { markupBps: number }
	turn?: string
	step?: number
	model?: string
	fallback?: boolean
	gatewayLogId?: string
	qty?: Record<string, number>
	/** `byok` for a BYOK leg (recorded as `byok_fee` at zero, never billed); defaults to `credits`. */
	credential?: 'credits' | 'byok'
}

/** Resolves the BYOK leg for a single `modelId` on the org's stored key; throws `ByokError` when unusable. */
export function resolveSingleByokLeg(
	db: HareDb,
	orgId: string,
	modelId: string,
	kek: string,
): Promise<ByokLeg> {
	return resolveByokLeg(modelId, (provider) =>
		getOrgProviderKeyForRequest(db, {
			organizationId: orgId,
			provider,
			kek,
		}),
	)
}

/**
 * Resolves BYOK legs for `modelIds` against the org's stored keys in a single D1 lookup, capturing
 * per-model `ByokError` failures without throwing so callers can evaluate the spend gate before failing closed.
 */
export async function resolveByokResultsBatch(params: {
	db: HareDb
	orgId: string
	modelIds: readonly string[]
	kek: string
	cache: Map<string, ByokLeg>
}): Promise<Map<string, ByokLegResult>> {
	const { db, orgId, modelIds, kek, cache } = params
	const resolved = new Map<string, ByokLegResult>()
	const providersByModel: Array<readonly [string, ByokProvider | null]> = []
	const seenProviders = new Set<ByokProvider>()
	const uniqueProviders: ByokProvider[] = []

	for (const id of modelIds) {
		const provider = byokProviderOf(id)
		providersByModel.push([id, provider] as const)
		if (provider !== null && !seenProviders.has(provider)) {
			seenProviders.add(provider)
			uniqueProviders.push(provider)
		}
	}

	const keyStates =
		uniqueProviders.length > 0
			? await getOrgProviderKeysForRequest(db, {
					organizationId: orgId,
					providers: uniqueProviders,
					kek,
				})
			: null

	for (const [id, provider] of providersByModel) {
		if (!provider) {
			const leg: ByokLeg = { kind: 'credits' }
			resolved.set(id, { ok: true, leg })
			cache.set(id, leg)
			continue
		}
		const state = keyStates?.get(provider)
		if (!state || state.status === 'missing') {
			const leg: ByokLeg = { kind: 'credits' }
			resolved.set(id, { ok: true, leg })
			cache.set(id, leg)
			continue
		}
		try {
			const leg = await resolveByokLeg(id, () => Promise.resolve(state))
			resolved.set(id, { ok: true, leg })
			cache.set(id, leg)
		} catch (error) {
			if (error instanceof ByokError) {
				resolved.set(id, { ok: false, error })
			} else {
				throw error
			}
		}
	}
	return resolved
}

/** Reads the org's markup and catalog prices for `models` fresh so updated pricing applies immediately. */
export async function fetchTurnBilling(
	db: HareDb,
	organizationId: string,
	models: string[],
): Promise<{ markupBps: number; prices: Map<string, Record<string, number>> }> {
	const [bps, prices] = await Promise.all([
		markupBps(db, organizationId),
		models.length > 0
			? catalogPrices(db, models)
			: Promise.resolve(new Map<string, Record<string, number>>()),
	])
	return { markupBps: bps, prices }
}

/** Evaluates the ledger spend gate for this agent (and, for sub-agents, the parent agent's gate too). */
export async function evaluateAgentSpendGate(params: {
	db: HareDb
	loaded: Loaded
	origin: TurnOrigin
	hareMode: string | undefined
	subAgent: SubAgentIdentity | undefined
	pendingMicroUsd?: number
	unbilled?: boolean
}): Promise<SpendGateDecision> {
	const { db, loaded, origin, hareMode, subAgent, pendingMicroUsd = 0, unbilled = false } = params
	const mode = parseHareMode(hareMode)
	const [selfDecision, parent] = await Promise.all([
		evaluateSpendGate(db, {
			pendingMicroUsd,
			unbilled,
			orgId: loaded.row.organizationId,
			agentId: loaded.row.agentId,
			// The definition allows any decimal; round to the nearest micro-USD rather than refuse every turn.
			agentCapMicroUsd: estimateToMicroUsd(loaded.def.limits.dailyCapUsd),
			capMode: loaded.def.limits.capMode,
			eventCeilingMicroUsd: estimateToMicroUsd(effectiveEventCeilingUsd(loaded.def.limits)),
			origin,
			mode,
		}),
		subAgent ? loadAgentTurn(db, subAgent.parentAgentId) : Promise.resolve(null),
	])
	if (selfDecision.action === 'refuse') return selfDecision
	if (!subAgent) return selfDecision
	if (!parent || parent.blocked || !parent.versionId) {
		return {
			action: 'refuse',
			refusal: {
				code: 'agent_suspended',
				message: 'The parent agent is paused or unavailable.',
			},
		}
	}
	if (parent.organizationId !== loaded.row.organizationId) {
		return {
			action: 'refuse',
			refusal: {
				code: 'agent_suspended',
				message: 'Sub-agent belongs to a different organization.',
			},
		}
	}
	const parentDef = parseDefinition(parent.definition)
	const parentDecision = await evaluateSpendGate(db, {
		pendingMicroUsd,
		unbilled,
		orgId: parent.organizationId,
		agentId: parent.agentId,
		agentCapMicroUsd: estimateToMicroUsd(parentDef.limits.dailyCapUsd),
		capMode: parentDef.limits.capMode,
		eventCeilingMicroUsd: estimateToMicroUsd(effectiveEventCeilingUsd(parentDef.limits)),
		origin,
		mode,
	})
	if (parentDecision.action === 'refuse') return parentDecision
	return {
		action: 'allow',
		downgraded: selfDecision.downgraded || parentDecision.downgraded,
	}
}

/**
 * Posts one charge to the org ledger, keyed `{orgId}:{ref}` so a replay charges nothing, and notifies
 * the caller to add it to the turn's cost shown in chat. Returns the micro-USD charged (0 on a replay).
 */
export async function recordLedgerCharge(params: {
	db: HareDb
	loaded: Loaded
	identity: { userId: string; parentAgentId?: string }
	input: LedgerChargeInput
	onTurnCost?: (turnId: string, amountMicroUsd: number) => void
}): Promise<number> {
	const { db, loaded, identity, input, onTurnCost } = params
	// Stable across eviction, so a replayed child charge keeps its ref; turn and tool-call ids keep refs unique.
	const childPrefix = identity.parentAgentId ? `sub:${loaded.row.agentId}:` : ''
	// A BYOK leg is recorded, never billed: no charge, no markup, and no base cost, whatever the catalog
	// says the model costs. The org's own provider or gateway bills it.
	const unbilled = input.credential === 'byok'
	const amount = unbilled ? 0 : chargeMicroUsd(input.cost, input.billing.markupBps)
	const charged = await charge(db, {
		orgId: loaded.row.organizationId,
		agentId: loaded.row.agentId,
		userId: identity.userId,
		...(identity.parentAgentId && { parentAgentId: identity.parentAgentId }),
		ref: `${loaded.row.organizationId}:${childPrefix}${input.ref}`,
		chargeMicroUsd: amount,
		baseMicroUsd: unbilled ? 0 : baseMicroUsd(input.cost),
		meter: input.meter,
		fallback: input.fallback ?? false,
		...(input.gatewayLogId && { gatewayLogId: input.gatewayLogId }),
		...(input.turn && { turnId: input.turn }),
		...(input.step !== undefined && { step: input.step }),
		...(input.model && { model: input.model }),
		...(input.qty && { qty: input.qty }),
		...(input.credential && { credential: input.credential }),
	})
	if (charged && input.turn) {
		onTurnCost?.(input.turn, amount)
	}
	return charged ? amount : 0
}

/**
 * Computes and posts the single `voice_sec` charge for a finished voice call: STT seconds + spoken
 * TTS characters at catalog rates, skipping catalog lookups and credit charges for BYOK models.
 */
export async function meterFinishedVoiceCall(params: {
	connectionId: string
	startedAt: number
	sttModel: string
	ttsChars: ReadonlyMap<string, number>
	loaded: Loaded
	billingFor: (
		loaded: Loaded,
		models: string[],
	) => Promise<{ markupBps: number; prices: Map<string, Record<string, number>> }>
	charge: (loaded: Loaded, input: LedgerChargeInput) => Promise<number>
}): Promise<void> {
	const {
		connectionId,
		startedAt,
		sttModel,
		ttsChars,
		loaded,
		billingFor,
		charge: postCharge,
	} = params
	const sttIsByok = byokProviderOf(sttModel) !== null
	const catalogModels: string[] = []
	if (!sttIsByok) catalogModels.push(sttModel)
	const nonByokTtsModels = new Set<string>()
	for (const model of ttsChars.keys()) {
		if (byokProviderOf(model) === null) {
			catalogModels.push(model)
			nonByokTtsModels.add(model)
		}
	}
	const billing = await billingFor(loaded, catalogModels)
	const seconds = Math.max(1, Math.ceil((Date.now() - startedAt) / 1000))
	const lines: Array<{ qty: number; price: number; per: number }> = []
	if (!sttIsByok) {
		const rate = voiceRate(billing.prices.get(sttModel), 'stt')
		if (rate) lines.push({ qty: seconds, ...rate })
		else console.error(`No catalog price for STT model ${sttModel}; call seconds not charged`)
	}
	let spoken = 0
	for (const [model, qty] of ttsChars) {
		spoken += qty
		if (!nonByokTtsModels.has(model)) continue
		const rate = voiceRate(billing.prices.get(model), 'tts')
		if (rate) lines.push({ qty, ...rate })
		else console.error(`No catalog price for TTS model ${model}; speech not charged`)
	}
	await postCharge(loaded, {
		meter: 'voice_sec',
		ref: `call:${connectionId}:${startedAt}:voice_sec`,
		cost: exactCost(lines),
		billing,
		model: sttModel,
		qty: { seconds, ttsChars: spoken },
	})
}
