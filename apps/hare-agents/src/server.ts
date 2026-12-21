import { routeAgentRequest } from 'agents'

export { HareChat } from './hare-chat'

export default {
	async fetch(request, env) {
		return (await routeAgentRequest(request, env)) ?? new Response('Not found', { status: 404 })
	},
} satisfies ExportedHandler<Env>
