// Landing page data loader. Takes env and db so tests can call it directly; `landing.ts` wraps it
// in a TanStack Start server function.
import { type Db, DEFAULT_MARKUP_BPS, offeredModels } from '@hare/data'
import { chargeMicroUsd, exactCost } from '@hare/kit'
import { type AuthEnv, isLaunched } from './auth'

export interface PricedChatModel {
	id: string
	label: string
	kind: 'chat'
	price: {
		input: number
		cachedInput?: number
		output: number
	}
}

export interface PricedVoiceModel {
	id: string
	label: string
	kind: 'tts' | 'stt'
	/** Marked-up integer micro-USD keyed by the catalog's exact unit string. */
	price: Record<string, number>
}

export type LandingData =
	| { launched: false }
	| {
			launched: true
			markupBps: number
			chat: PricedChatModel[]
			tts: PricedVoiceModel[]
			stt: PricedVoiceModel[]
	  }

/** Exact catalog price × markup in basis points, rounded up once (same math as billing). */
export function applyMarkup(microUsd: number, markupBps: number = DEFAULT_MARKUP_BPS): number {
	return chargeMicroUsd(exactCost([{ qty: 1, price: microUsd, per: 1 }]), markupBps)
}

function mapVoiceModels(
	kind: 'tts' | 'stt',
	rows: Awaited<ReturnType<typeof offeredModels>>,
	markupBps: number,
): PricedVoiceModel[] {
	return rows.flatMap((row) => {
		if (!row.price) return []
		const price = Object.fromEntries(
			Object.entries(row.price).map(([unit, raw]) => [unit, applyMarkup(raw, markupBps)]),
		)
		if (Object.keys(price).length === 0) return []
		return [{ id: row.id, label: row.label, kind, price }]
	})
}

export async function loadLandingData(options: {
	env: Pick<AuthEnv, 'HARE_LAUNCHED'>
	db: Db
}): Promise<LandingData> {
	if (!isLaunched(options.env)) return { launched: false }

	const markupBps = DEFAULT_MARKUP_BPS
	const [chatRows, ttsRows, sttRows] = await Promise.all([
		offeredModels(options.db, 'chat'),
		offeredModels(options.db, 'tts'),
		offeredModels(options.db, 'stt'),
	])

	const chat: PricedChatModel[] = chatRows.flatMap((row) => {
		if (!row.price || row.price.input === undefined || row.price.output === undefined) return []
		return [
			{
				id: row.id,
				label: row.label,
				kind: 'chat' as const,
				price: {
					input: applyMarkup(row.price.input, markupBps),
					...(row.price.cachedInput !== undefined
						? { cachedInput: applyMarkup(row.price.cachedInput, markupBps) }
						: {}),
					output: applyMarkup(row.price.output, markupBps),
				},
			},
		]
	})

	return {
		launched: true,
		markupBps,
		chat,
		tts: mapVoiceModels('tts', ttsRows, markupBps),
		stt: mapVoiceModels('stt', sttRows, markupBps),
	}
}
