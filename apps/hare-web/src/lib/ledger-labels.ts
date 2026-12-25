// Plain-language names for the enum values a ledger entry carries. The API types these columns as strings, so
// a value this build does not know yet is shown as it is rather than hidden.

const KIND_LABELS: Record<string, string> = {
	grant: 'Credit grant',
	charge: 'Charge',
	adjust: 'Adjustment',
}

const METER_LABELS: Record<string, string> = {
	tokens: 'Model tokens',
	web_search: 'Web search',
	voice_sec: 'Voice',
	compaction: 'Context summary',
	// The meter's name predates the decision not to bill these: the entry is always zero.
	byok_fee: 'Own provider key (not billed)',
}

const COST_SOURCE_LABELS: Record<string, string> = {
	catalog: 'Catalog price',
	gateway: 'AI Gateway cost',
}

/** What an entry is for: the meter on a charge, otherwise the kind of entry. */
export function ledgerEntryLabel(entry: { kind: string; meter: string | null }): string {
	return entry.meter
		? (METER_LABELS[entry.meter] ?? entry.meter)
		: (KIND_LABELS[entry.kind] ?? entry.kind)
}

/**
 * Which credential paid for a charge. A self-hosted deployment records `credits` too but keeps no credit
 * balance: its own Cloudflare account pays.
 */
export function credentialLabel(options: {
	credential: string | null
	mode: string | undefined
}): string | null {
	if (options.credential === 'byok') return 'Your provider key'
	if (options.credential !== 'credits') return options.credential
	return options.mode === 'self' ? 'Self-hosted account' : 'Hare credits'
}

export function costSourceLabel(costSource: string | null): string | null {
	return costSource === null ? null : (COST_SOURCE_LABELS[costSource] ?? costSource)
}
