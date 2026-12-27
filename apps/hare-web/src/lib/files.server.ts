// Shared service-binding file attachment store used by `/api/v1` and `/mcp` via Workers RPC.
import { env } from 'cloudflare:workers'
import { type AgentFileStore, OperationError } from '@hare/core'

export const agentFilesViaBinding: AgentFileStore = {
	async upload(input) {
		const response = await env.HARE_AGENTS.uploadAgentFile(input)
		if (!response.ok) {
			throw new OperationError(response.status, response.message)
		}
		return response.result
	},
	async download(input) {
		const response = await env.HARE_AGENTS.downloadAgentFile(input)
		if (!response.ok) {
			throw new OperationError(response.status, response.message)
		}
		return response.result
	},
	async list(input) {
		const response = await env.HARE_AGENTS.listAgentFiles(input)
		if (!response.ok) {
			throw new OperationError(response.status, response.message)
		}
		return response.result.files
	},
	async delete(input) {
		const response = await env.HARE_AGENTS.deleteAgentFile(input)
		if (!response.ok) {
			throw new OperationError(response.status, response.message)
		}
		return response.result
	},
}
