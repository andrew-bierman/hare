/**
 * Version awareness: which build the page, the Worker and the agent run, and
 * what the app makes of a difference. Ported from Tern `src/client/lib/version.ts`.
 */
import type { WorkerVersion } from './settings-response'

export type VersionStatus = {
	/** The Worker serves a different build than the page loaded with: reloading picks it up. */
	reload: boolean
	/** The agent still runs an older build than the page; it adopts the page's once it hibernates. */
	agentUpdating: boolean
}

/**
 * `page` is the build the page loaded with, `served` the build the Worker
 * serves now, `agent` the build the agent reported (null from an agent older
 * than the version field). Unknown builds raise nothing.
 */
export function versionStatus(
	page: WorkerVersion | null,
	served: WorkerVersion | undefined,
	agent: WorkerVersion | null | undefined,
): VersionStatus {
	return {
		reload: !!page && !!served && served.id !== page.id,
		agentUpdating: agentBehind(page, agent),
	}
}

/** Whether the agent runs a build uploaded before the page's. */
export function agentBehind(page: WorkerVersion | null, agent: WorkerVersion | null | undefined) {
	if (!page || agent === undefined) return false
	if (agent === null) return true
	return agent.id !== page.id && Date.parse(agent.timestamp) < Date.parse(page.timestamp)
}

/** A build as Settings shows it: the short id and when it was deployed. */
export function versionLabel(version: WorkerVersion, locale?: string) {
	const at = new Date(version.timestamp).toLocaleString(locale, {
		dateStyle: 'medium',
		timeStyle: 'short',
	})
	return `${version.id.slice(0, 8)} · ${at}`
}
