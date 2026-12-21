import { Think } from '@cloudflare/think'

/**
 * The hosted chat agent, one instance per conversation. A stub until A4 loads
 * the agent definition per turn and routes every model call through the gateway.
 */
export class HareChat extends Think<Env> {
	override getModel() {
		return '@cf/deepseek-ai/deepseek-v4.1-flash-1214'
	}
}
