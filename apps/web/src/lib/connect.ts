// Browser-safe Eden API call for connect tokens; signing stays in connect-token.ts.
import { apiClient, unwrap } from './api-client'

/** `connectToken({ agentId })`: call it before every (re)connect; tokens last five minutes. */
export async function connectToken(input: { agentId: string }) {
	return unwrap(
		await (await apiClient()).v1.agents({ agentId: input.agentId })['connect-token'].post(),
	)
}
