// What an agent may do to itself (`tools.selfSettings`): the settings operations behind `/mcp`, bound to one
// agent and to the member it is talking to. The model names neither, so it can reach no other agent and no
// more than that member's own role allows; `@hare/definition`'s rules then limit what may change.
import {
	AgentDefinitionV1,
	applySelfChanges,
	SELF_EDITABLE,
	type SelfSettingsChange,
	selfReadable,
	selfRestorable,
} from '@hare/definition'
import { byokForOrg } from './live-byok-models'
import { authorize, invoke, type OperationDeps, OperationError, type Principal } from './operation'
import {
	catalogOptions,
	getAgentDefinitionOp,
	getAgentInOrg,
	saveAgentVersion,
	saveAgentVersionOp,
} from './settings'
import { listAgentVersionsOp, versionDefinition } from './versions'

export type { OperationDeps }

export const SELF_SETTINGS_VIEWS = ['settings', 'models', 'voices', 'versions'] as const
export type SelfSettingsView = (typeof SELF_SETTINGS_VIEWS)[number]

/** The agent, and the member whose permissions it acts with. */
export interface SelfSettingsScope {
	organizationId: string
	agentId: string
	userId: string
}

/** No platform-admin rights, whoever the member is. */
const principalOf = (scope: SelfSettingsScope): Principal => ({
	user: { id: scope.userId, name: '', email: '', image: null },
	scopedOrganizationId: scope.organizationId,
	isPlatformAdmin: async () => false,
})

export async function readSelfSettings(options: {
	deps: OperationDeps
	scope: SelfSettingsScope
	view: SelfSettingsView
}) {
	const { deps, scope, view } = options
	const principal = principalOf(scope)
	const { agentId, organizationId } = scope
	if (view === 'versions')
		return invoke(listAgentVersionsOp, deps, principal, { agentId }, organizationId)
	const { agent, canEdit, definition, sent } = await invoke(
		getAgentDefinitionOp,
		deps,
		principal,
		{ agentId },
		organizationId,
	)
	const def = AgentDefinitionV1.parse(definition)
	if (view === 'settings')
		return {
			version: agent.versionNumber,
			memberCanChange: canEdit,
			settings: selfReadable(def),
			effortSent: sent,
			/** `off`: can only be turned off. `lower`: can only be lowered. */
			changeable: SELF_EDITABLE,
		}
	const [catalog, { models: own }] = await Promise.all([
		catalogOptions(deps),
		byokForOrg(deps, organizationId),
	])
	if (view === 'models')
		return {
			current: def.model.id,
			models: catalog.chat.map(({ id, label, price, efforts }) => ({ id, label, price, efforts })),
			onOwnKey: own.chat.filter((m) => m.hasKey).map(({ id, label }) => ({ id, label })),
		}
	const { tts, live } = def.voice
	return {
		calls: {
			setting: 'voice.tts.speaker',
			current: tts.speaker,
			speakers: [...catalog.tts, ...own.tts].find((m) => m.id === tts.model)?.speakers ?? [],
		},
		live: {
			setting: 'voice.live.speaker',
			current: live.speaker,
			speakers: own.live.find((m) => m.id === live.model)?.speakers ?? [],
		},
	}
}

/** Saves a new version with the changes, or with an earlier version's settings. A member has approved it. */
export async function changeSelfSettings(options: {
	deps: OperationDeps
	scope: SelfSettingsScope
	request: { changes: readonly SelfSettingsChange[] } | { restoreVersion: number }
}) {
	const { deps, scope, request } = options
	await authorize(deps, principalOf(scope), saveAgentVersionOp.permission, scope.organizationId)
	const agent = { db: deps.db, organizationId: scope.organizationId, agentId: scope.agentId }
	// The stored definition, not the masked one members read, so saving cannot write a mask back.
	const current = AgentDefinitionV1.parse((await getAgentInOrg(agent)).definition)
	if (!current.tools.selfSettings)
		throw new OperationError('FORBIDDEN', 'Changing its own settings is turned off for this agent.')
	const result =
		'changes' in request
			? { kept: [], ...applySelfChanges(current, request.changes) }
			: selfRestorable(
					current,
					AgentDefinitionV1.parse(
						await versionDefinition({ ...agent, versionNumber: request.restoreVersion }),
					),
				)
	if (!result.ok) throw new OperationError('BAD_REQUEST', result.problem)
	const { definition, changed, kept } = result
	if (changed.length === 0) return { saved: false, note: 'Nothing would change.', kept }
	const { versionNumber } = await saveAgentVersion({
		...agent,
		ai: deps.ai,
		background: deps.background,
		userId: scope.userId,
		definition,
		hareHosts: deps.hareHosts ?? [],
	})
	return {
		saved: true,
		version: versionNumber,
		changed,
		/** Differences the agent may not make itself, left as they were. */
		kept,
		note: 'Applies from the next message.',
	}
}
