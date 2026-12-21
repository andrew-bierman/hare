import { createDb, refreshCatalog } from '@hare/data'
import { fetchCatalog } from '@hare/kit'
import { routeAgentRequest } from 'agents'

export { HareChat } from './hare-chat'

export default {
	async fetch(request, env) {
		return (await routeAgentRequest(request, env)) ?? new Response('Not found', { status: 404 })
	},
	async scheduled(controller, env) {
		const fetched = await fetchCatalog(env.AI)
		await refreshCatalog(createDb(env.DB), fetched, new Date(controller.scheduledTime))
	},
} satisfies ExportedHandler<Env>
