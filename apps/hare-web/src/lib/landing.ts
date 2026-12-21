// Browser-safe Eden API call for the public landing page.
import { apiClient, unwrap } from './api-client'

export type { LandingData, PricedChatModel, PricedVoiceModel } from '@hare/core/schemas'

export async function getLandingData() {
	return unwrap(await (await apiClient()).v1.landing.get())
}
