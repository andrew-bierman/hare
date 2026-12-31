// The live model list of a provider or gateway the organization has a key for. A list is only a help: any model
// id can still be typed, so a provider that has none, or does not answer, returns no models and says why.
import { isModelId } from '@hare/definition'
import { type ByokConnection, modelsEndpoint, type ProviderFetch } from './byok-endpoint'

/** Longest answer read. OpenRouter's list, one of the longest, is under 1 MB. */
const MAX_LIST_BYTES = 8 * 1024 * 1024
const MAX_MODELS = 5000

export interface ProviderModel {
	/** The id an agent selects it by: `<provider>/<the provider's own id>`. */
	id: string
	label: string
}

/** A provider's model with the day the provider says it was released, when it says. */
export interface ListedModel extends ProviderModel {
	released?: string
}

export interface ProviderModelList {
	models: ListedModel[]
	/** Why there are no models to show, or null. Never holds a credential. */
	detail: string | null
}

const none = (detail: string): ProviderModelList => ({ models: [], detail })

/** Reads at most `MAX_LIST_BYTES`; null when the answer is longer or is not JSON. */
export async function readJson(response: Response): Promise<unknown> {
	const contentLength = response.headers.get('content-length')
	if (contentLength) {
		const declared = Number.parseInt(contentLength, 10)
		if (Number.isFinite(declared) && declared > MAX_LIST_BYTES) {
			await response.body?.cancel().catch(() => {})
			return null
		}
	}
	const reader = response.body?.getReader()
	if (!reader) return null
	const decoder = new TextDecoder()
	let text = ''
	let size = 0
	try {
		for (;;) {
			const { done, value } = await reader.read()
			if (done) break
			size += value.byteLength
			if (size > MAX_LIST_BYTES) {
				await reader.cancel().catch(() => {})
				return null
			}
			text += decoder.decode(value, { stream: true })
		}
	} finally {
		reader.releaseLock()
	}
	try {
		return JSON.parse(text + decoder.decode())
	} catch {
		return null
	}
}

function optionalString(value: unknown): string | null | undefined {
	if (value === undefined || value === null || typeof value === 'string') return value
	return null
}

function isOptionalStringField(value: unknown): boolean {
	return value === undefined || value === null || typeof value === 'string'
}

/** The Google methods an agent calls a model with: a turn, and a Live API session. */
const AGENT_METHODS = new Set(['generateContent', 'bidiGenerateContent'])

/** The day in an Anthropic `created_at` (ISO) or an OpenAI-style `created` (Unix seconds; 0 when unknown). */
function releaseDay(value: unknown): string | null {
	const ms =
		typeof value === 'number' ? value * 1000 : typeof value === 'string' ? Date.parse(value) : 0
	const date = new Date(ms)
	return ms > 0 && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : null
}

/** The models in a provider's answer that an agent can select, or null when it is not a model list. */
export function parseModelList(provider: string, body: unknown): ListedModel[] | null {
	if (!body || typeof body !== 'object' || Array.isArray(body)) return null
	const record = body as Record<string, unknown>
	// OpenAI, Anthropic and every OpenAI-compatible gateway use `data`; Google uses `models`.
	if (record.data !== undefined && record.data !== null && !Array.isArray(record.data)) return null
	if (record.models !== undefined && record.models !== null && !Array.isArray(record.models)) {
		return null
	}
	const entries = Array.isArray(record.data)
		? record.data
		: Array.isArray(record.models)
			? record.models
			: undefined
	if (!entries) return null
	const models = new Map<string, ListedModel>()
	for (const entry of entries) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
		const item = entry as Record<string, unknown>
		if (
			!isOptionalStringField(item.id) ||
			!isOptionalStringField(item.name) ||
			!isOptionalStringField(item.display_name) ||
			!isOptionalStringField(item.displayName)
		) {
			continue
		}
		const rawMethods = item.supportedGenerationMethods
		if (rawMethods !== undefined && rawMethods !== null) {
			if (!Array.isArray(rawMethods) || !rawMethods.every((m) => typeof m === 'string')) continue
			if (!rawMethods.some((m) => AGENT_METHODS.has(m))) continue
		}
		const rawId = optionalString(item.id)
		const rawName = optionalString(item.name)
		const upstream = rawId ?? rawName?.replace(/^models\//, '')
		const id = `${provider}/${upstream}`
		if (!upstream || !isModelId(id)) continue
		const label = optionalString(item.display_name) || optionalString(item.displayName) || upstream
		const released = releaseDay(item.created_at ?? item.created)
		models.set(id, { id, label, ...(released && { released }) })
		if (models.size >= MAX_MODELS) break
	}
	return [...models.values()]
}

export async function listProviderModels(
	options: ByokConnection & {
		hareHosts?: readonly string[]
		fetch?: ProviderFetch
		timeoutMs?: number
	},
): Promise<ProviderModelList> {
	const { provider } = options
	const endpoint = modelsEndpoint({ ...options, fullPage: true })
	if (endpoint.status !== 'ok') return none(`${provider} has no model list Hare can read.`)
	try {
		const response = await endpoint.send()
		if (!response.ok) {
			await response.body?.cancel().catch(() => {})
			return none(`${endpoint.host} did not list its models (HTTP ${response.status}).`)
		}
		const models = parseModelList(provider, await readJson(response))
		if (!models?.length) return none(`${endpoint.host} did not list any models.`)
		return { models, detail: null }
	} catch {
		return none(`${endpoint.host} did not answer.`)
	}
}
