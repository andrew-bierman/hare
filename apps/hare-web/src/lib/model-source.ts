import { modelProviderOf } from '@hare/definition'
import { isCustomProviderModelId, isGatewayModelId } from '@hare/kit/browser'

/** Where a model runs, read from its id. Two sources can offer models with the same label. */
export function modelSourceLabel(id: string): string | null {
	if (modelProviderOf(id) === 'workers-ai') return 'Workers AI'
	// Custom provider ids also look like gateway catalog ids, so they are checked first.
	if (isCustomProviderModelId(id)) return 'AI Gateway custom provider'
	return isGatewayModelId(id) ? 'AI Gateway' : null
}
