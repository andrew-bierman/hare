// The live model list of a provider or gateway the organization has a key for. A list is only a help: any model
// id can still be typed, so a provider that has none, or does not answer, returns no models and says why.
import { isModelId } from '@hare/definition'
import { VENDOR_MODELS } from '@hare/kit/browser'
import { z } from 'zod'
import { type ByokConnection, modelsEndpoint, type ProviderFetch } from './byok-endpoint'

/** Longest answer read. OpenRouter's list, one of the longest, is under 1 MB. */
const MAX_LIST_BYTES = 8 * 1024 * 1024
const MAX_MODELS = 5000

const ModelList = z.object({
	/** OpenAI, Anthropic and every OpenAI-compatible gateway. */
	data: z.array(z.unknown()).nullish(),
	/** Google. */
	models: z.array(z.unknown()).nullish(),
})
const ListedModel = z.object({
	id: z.string().nullish(),
	name: z.string().nullish(),
	display_name: z.string().nullish(),
	displayName: z.string().nullish(),
	supportedGenerationMethods: z.array(z.string()).nullish(),
})

export interface ProviderModel {
	/** The id an agent selects it by: `<provider>/<the provider's own id>`. */
	id: string
	label: string
}

export interface ProviderModelList {
	models: ProviderModel[]
	/** Why there are no models to show, or null. Never holds a credential. */
	detail: string | null
}

const none = (detail: string): ProviderModelList => ({ models: [], detail })

function curatedChatModels(provider: string): ProviderModel[] {
	return VENDOR_MODELS.chat
		.filter((m) => m.id.startsWith(`${provider}/`))
		.map((m) => ({ id: m.id, label: m.label }))
}

/** Reads at most `MAX_LIST_BYTES`; null when the answer is longer or is not JSON. */
export async function readJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader()
	if (!reader) return null
	const decoder = new TextDecoder()
	let text = ''
	let size = 0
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
	try {
		return JSON.parse(text + decoder.decode())
	} catch {
		return null
	}
}

/** The models in a provider's answer that an agent can select, or null when it is not a model list. */
export function parseModelList(provider: string, body: unknown): ProviderModel[] | null {
	const list = ModelList.safeParse(body)
	const entries = list.success ? (list.data.data ?? list.data.models) : undefined
	if (!entries) return null
	const models = new Map<string, ProviderModel>()
	for (const entry of entries) {
		const parsed = ListedModel.safeParse(entry)
		if (!parsed.success) continue
		const model = parsed.data
		const methods = model.supportedGenerationMethods
		if (methods && !methods.includes('generateContent')) continue
		const upstream = model.id ?? model.name?.replace(/^models\//, '')
		const id = `${provider}/${upstream}`
		if (!upstream || !isModelId(id)) continue
		models.set(id, { id, label: model.display_name || model.displayName || upstream })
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
			// MiniMax's OpenAI-compatible API often omits GET /v1/models (404); fall back to curated models
			// without masking auth (401/403) or upstream server failures.
			if (provider === 'minimax' && response.status === 404) {
				const fallback = curatedChatModels(provider)
				if (fallback.length > 0) return { models: fallback, detail: null }
			}
			return none(`${endpoint.host} did not list its models (HTTP ${response.status}).`)
		}
		const models = parseModelList(provider, await readJson(response))
		if (!models?.length) {
			if (provider === 'minimax') {
				const fallback = curatedChatModels(provider)
				if (fallback.length > 0) return { models: fallback, detail: null }
			}
			return none(`${endpoint.host} did not list any models.`)
		}
		return { models, detail: null }
	} catch {
		return none(`${endpoint.host} did not answer.`)
	}
}
