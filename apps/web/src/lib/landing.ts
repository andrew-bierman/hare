// Browser-safe Eden API call for the public landing page.
import { apiClient, unwrap } from './api-client'

export async function getLandingData() {
	return unwrap(await (await apiClient()).v1.landing.get())
}
