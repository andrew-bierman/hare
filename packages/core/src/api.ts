// Elysia HTTP API generated from @hare/core operations, targeting Cloudflare Workers (aot: false).
import { openapi } from '@elysiajs/openapi'
import { describeError, isTransientDbError } from '@hare/data'
import { contentDispositionHeader, formatAttachmentSize, MAX_ATTACHMENT_BYTES } from '@hare/kit'
import { Elysia } from 'elysia'
import { CloudflareAdapter } from 'elysia/adapter/cloudflare-worker'
import * as z from 'zod'
import {
	addOrgProviderKeyOp,
	AddOrgProviderKeyBody,
	checkProviderConnectionOp,
	deleteOrgProviderKeyOp,
	listOrgProviderKeysOp,
	listOrgProviderModelsOp,
	rotateOrgProviderKeyOp,
	testOrgProviderKeyOp,
} from './byok'
import { getActivityOp } from './activity'
import {
	createAgentOp,
	deleteAgentOp,
	DuplicateAgentBody,
	duplicateAgentOp,
	listAgentsOp,
	listArchivedAgentsOp,
	newAgentOptionsOp,
	SetAgentArchivedBody,
	setAgentArchivedOp,
	SetAgentPausedBody,
	setAgentPausedOp,
} from './agents'
import { exportAgentOp, importAgentOp, previewImportOp } from './export-import'
import {
	deleteAgentFileOp,
	downloadAgentFileBytes,
	listAgentFilesOp,
	UploadAgentFileOutput,
	uploadAgentFileBytes,
	uploadAgentFileOp,
} from './files'
import {
	acceptInviteOp,
	ChangeMemberRoleBody,
	changeMemberRoleOp,
	createInviteLinkOp,
	InviteByEmailBody,
	inviteByEmailOp,
	getInviteInfo,
	InviteInfoOutput,
	leaveOrganizationOp,
	listMembersAndInvitesOp,
	removeMemberOp,
	revokeInviteOp,
} from './members'
import { getEmailSignInSettingsOp, SetEmailSignInBody, setEmailSignInOp } from './sign-in-settings'
import { getMcpConnectionsOp } from './mcp'
import { listMcpCatalogOp, ListMcpCatalogQuery } from './mcp-catalog'
import {
	clearMcpServerSecretOp,
	getMcpServerSecretStatusOp,
	SetMcpServerSecretBody,
	setMcpServerSecretOp,
} from './mcp-secrets'
import { listLinkedAccountsOp, unlinkAccountOp } from './linked-accounts'
import { listConnectedAppsOp, revokeConnectedAppOp } from './oauth-clients'
import { searchOpenApiOp, SearchOpenApiQuery } from './openapi-search'
import {
	authorize,
	invoke,
	type Operation,
	type OperationDeps,
	OperationError,
	type Permission,
	type Principal,
} from './operation'
import {
	getNotificationPreferencesOp,
	listPushDevicesOp,
	RegisterPushDeviceInput,
	registerPushDeviceOp,
	UnregisterPushDeviceInput,
	unregisterPushDeviceOp,
	UpdateNotificationPreferencesInput,
	updateNotificationPreferencesOp,
} from './notifications'
import { deleteAccountOp } from './delete-account'
import { createConnectTokenOp, getLandingDataOp, getMeOp, getSignInConfigOp } from './session'
import { CreateLiveSessionBody, createLiveSessionOp } from './live-session'
import {
	getPushStatusOp,
	PushPreferenceInput,
	PushSubscriptionInput,
	setPushPreferenceOp,
	subscribePushOp,
	UnsubscribePushInput,
	unsubscribePushOp,
} from './push'
import { reportMessageOp } from './reports'
import { RunAgentBodyInput, runAgentOp } from './runs'
import {
	ListAgentVersionsQuery,
	ReportMessageInput,
	RestoreAgentVersionBody,
	SaveAgentBodyInput,
} from './schemas'
import {
	getAgentDefinitionOp,
	getAgentSettingsOp,
	getAgentSettingsSpecOp,
	saveAgentVersionOp,
} from './settings'
import { listAgentVersionsOp, restoreAgentVersionOp } from './versions'
import {
	archiveAgentSkillOp,
	listAgentSkillsOp,
	ListAgentSkillsQuery,
	SaveAgentSkillBody,
	saveAgentSkillOp,
} from './skills'
import {
	ActivityInput,
	DailySpendInput,
	GrantCreditsBody,
	SetOrgCapsBody,
	SetOrgSuspendedBody,
	SetOrgVoiceBody,
	UsageEntriesInput,
	UsageSummaryInput,
} from './schemas'
import {
	getDailySpendOp,
	getUsageSummaryOp,
	grantCreditsOp,
	listAdminOrgsOp,
	listAdminReconcileRunsOp,
	listLedgerEntriesOp,
	setOrgCapsOp,
	setOrgSuspendedOp,
	setOrgTimezoneOp,
	setOrgVoiceOp,
} from './usage-admin'
import { IsPlatformAdminOutput } from './usage-admin-schemas'
import {
	createOrRotateWebhookEndpointOp,
	deleteWebhookEndpointOp,
	getWebhookEndpointOp,
	SetWebhookEnabledBody,
	setWebhookEndpointEnabledOp,
} from './webhooks'
import {
	cancelWorkflowRunOp,
	DecideWorkflowApprovalBody,
	decideWorkflowApprovalOp,
	getWorkflowRunOp,
	listWorkflowRunsOp,
	ListWorkflowRunsQuery,
	StartWorkflowRunBody,
	startWorkflowRunOp,
} from './workflows'

export interface ApiDeps extends OperationDeps {
	principal: (request: Request) => Promise<Principal | null>
}

const INVITE_COOKIE = 'hare_invite'
const OkOutput = z.object({ ok: z.boolean() })

function inviteCookieHeader(request: Request, value: string, maxAge: number) {
	const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
	return `${INVITE_COOKIE}=${value}; HttpOnly; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`
}

function opRoute<
	TInput extends z.ZodTypeAny,
	TOutput extends z.ZodTypeAny,
	TResult,
	TPermission extends Permission = Permission,
>(
	deps: ApiDeps,
	op: Operation<TInput, TOutput, TResult, TPermission>,
	opts: {
		hasBody: boolean
		bodySchema?: z.ZodTypeAny
		querySchema?: z.ZodTypeAny
		input?: (
			params: Record<string, string | undefined>,
			body: unknown,
			query: Record<string, unknown>,
		) => unknown
	},
) {
	return {
		handler: async (ctx: {
			request: Request
			params: {
				orgId?: string
				agentId?: string
				fileId?: string
				serverName?: string
				provider?: string
				memberId?: string
				invitationId?: string
				consentId?: string
				accountId?: string
				runId?: string
				stepId?: string
				slug?: string
			}
			body?: unknown
			query?: Record<string, unknown>
			set: { headers: Record<string, string | number | undefined> }
		}) => {
			ctx.set.headers['cache-control'] = 'no-store'
			// Public operations never require a session or run auth checks.
			const principal = op.permission.kind === 'public' ? null : await deps.principal(ctx.request)
			const rawInput = opts.input
				? opts.input(ctx.params, ctx.body, ctx.query ?? {})
				: opts.hasBody
					? ctx.body
					: undefined
			const requestOrigin = new URL(ctx.request.url).origin
			const requestHost =
				(ctx.request.headers.get('host') ?? '').split(':')[0] || new URL(ctx.request.url).hostname
			const hareHosts = [...(deps.hareHosts ?? []), requestHost].filter(Boolean)
			return invoke(
				op,
				{ ...deps, hareHosts, webhookBaseUrl: deps.webhookBaseUrl || requestOrigin },
				principal,
				rawInput,
				ctx.params.orgId,
			)
		},
		hook: {
			...(opts.hasBody ? { body: opts.bodySchema ?? op.input } : {}),
			...(opts.querySchema ? { query: opts.querySchema } : {}),
			...(op.output ? { response: op.output } : {}),
			detail: { summary: op.summary, operationId: op.name },
		},
	}
}

/**
 * Builds the `/api/v1` Elysia app without calling `.compile()`: `CloudflareAdapter.beforeCompile`
 * compiles routes with `new Function`, which workerd forbids even when `aot: false`.
 */
export function createApi(deps: ApiDeps) {
	const me = opRoute(deps, getMeOp, { hasBody: false })
	const deleteAccount = opRoute(deps, deleteAccountOp, { hasBody: false })
	const landing = opRoute(deps, getLandingDataOp, { hasBody: false })
	const signInConfig = opRoute(deps, getSignInConfigOp, { hasBody: false })
	const connectToken = opRoute(deps, createConnectTokenOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const createLiveSession = opRoute(deps, createLiveSessionOp, {
		hasBody: true,
		bodySchema: CreateLiveSessionBody,
		input: (params, body) => ({
			agentId: params.agentId,
			...(body as Record<string, unknown>),
		}),
	})
	const list = opRoute(deps, listAgentsOp, { hasBody: false })
	const listArchived = opRoute(deps, listArchivedAgentsOp, { hasBody: false })
	const setArchived = opRoute(deps, setAgentArchivedOp, {
		hasBody: true,
		bodySchema: SetAgentArchivedBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
		}),
	})
	const options = opRoute(deps, newAgentOptionsOp, { hasBody: false })
	const create = opRoute(deps, createAgentOp, { hasBody: true })
	const duplicate = opRoute(deps, duplicateAgentOp, {
		hasBody: true,
		bodySchema: DuplicateAgentBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
		}),
	})
	const setPaused = opRoute(deps, setAgentPausedOp, {
		hasBody: true,
		bodySchema: SetAgentPausedBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
		}),
	})
	const deleteAgent = opRoute(deps, deleteAgentOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const agentSettings = opRoute(deps, getAgentSettingsOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const agentDefinition = opRoute(deps, getAgentDefinitionOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const agentSettingsSpec = opRoute(deps, getAgentSettingsSpecOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const saveVersion = opRoute(deps, saveAgentVersionOp, {
		hasBody: true,
		bodySchema: SaveAgentBodyInput,
		input: (params, body) => ({
			agentId: params.agentId,
			definition:
				body && typeof body === 'object' && 'definition' in body
					? (body as { definition: unknown }).definition
					: undefined,
		}),
	})
	const listVersions = opRoute(deps, listAgentVersionsOp, {
		hasBody: false,
		querySchema: ListAgentVersionsQuery,
		input: (params, _body, query) => ({ ...query, agentId: params.agentId }),
	})
	const restoreVersion = opRoute(deps, restoreAgentVersionOp, {
		hasBody: true,
		bodySchema: RestoreAgentVersionBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
		}),
	})
	const listSkills = opRoute(deps, listAgentSkillsOp, {
		hasBody: false,
		querySchema: ListAgentSkillsQuery,
		input: (params, _body, query) => ({ ...query, agentId: params.agentId }),
	})
	const saveSkill = opRoute(deps, saveAgentSkillOp, {
		hasBody: true,
		bodySchema: SaveAgentSkillBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
			slug: params.slug,
		}),
	})
	const archiveSkill = opRoute(deps, archiveAgentSkillOp, {
		hasBody: false,
		input: (params) => ({
			agentId: params.agentId,
			slug: params.slug,
		}),
	})
	const runAgent = opRoute(deps, runAgentOp, {
		hasBody: true,
		bodySchema: RunAgentBodyInput,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
		}),
	})
	const listAgentFiles = opRoute(deps, listAgentFilesOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const deleteAgentFile = opRoute(deps, deleteAgentFileOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId, fileId: params.fileId }),
	})
	const startWorkflowRun = opRoute(deps, startWorkflowRunOp, {
		hasBody: true,
		bodySchema: StartWorkflowRunBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
		}),
	})
	const listWorkflowRuns = opRoute(deps, listWorkflowRunsOp, {
		hasBody: false,
		querySchema: ListWorkflowRunsQuery,
		input: (params, _body, query) => ({ ...query, agentId: params.agentId }),
	})
	const getWorkflowRun = opRoute(deps, getWorkflowRunOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId, runId: params.runId }),
	})
	const cancelWorkflowRun = opRoute(deps, cancelWorkflowRunOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId, runId: params.runId }),
	})
	const decideWorkflowApproval = opRoute(deps, decideWorkflowApprovalOp, {
		hasBody: true,
		bodySchema: DecideWorkflowApprovalBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			agentId: params.agentId,
			runId: params.runId,
			stepId: params.stepId,
		}),
	})
	const listMcpCatalog = opRoute(deps, listMcpCatalogOp, {
		hasBody: false,
		querySchema: ListMcpCatalogQuery,
		input: (_params, _body, query) => query,
	})
	const mcpConnections = opRoute(deps, getMcpConnectionsOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const mcpSecretStatus = opRoute(deps, getMcpServerSecretStatusOp, {
		hasBody: false,
		input: (params) => ({
			orgId: params.orgId,
			agentId: params.agentId,
			serverName: params.serverName,
		}),
	})
	const setMcpSecret = opRoute(deps, setMcpServerSecretOp, {
		hasBody: true,
		bodySchema: SetMcpServerSecretBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
			agentId: params.agentId,
			serverName: params.serverName,
		}),
	})
	const clearMcpSecret = opRoute(deps, clearMcpServerSecretOp, {
		hasBody: false,
		input: (params) => ({
			orgId: params.orgId,
			agentId: params.agentId,
			serverName: params.serverName,
		}),
	})
	const byokList = opRoute(deps, listOrgProviderKeysOp, {
		hasBody: false,
		input: (params) => ({ orgId: params.orgId }),
	})
	const byokAdd = opRoute(deps, addOrgProviderKeyOp, {
		hasBody: true,
		bodySchema: AddOrgProviderKeyBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
			provider: params.provider,
		}),
	})
	const byokRotate = opRoute(deps, rotateOrgProviderKeyOp, {
		hasBody: true,
		bodySchema: AddOrgProviderKeyBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
			provider: params.provider,
		}),
	})
	const byokTest = opRoute(deps, testOrgProviderKeyOp, {
		hasBody: false,
		input: (params) => ({ orgId: params.orgId, provider: params.provider }),
	})
	const byokCheck = opRoute(deps, checkProviderConnectionOp, {
		hasBody: true,
		bodySchema: AddOrgProviderKeyBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
			provider: params.provider,
		}),
	})
	const byokModels = opRoute(deps, listOrgProviderModelsOp, {
		hasBody: false,
		input: (params) => ({ orgId: params.orgId, provider: params.provider }),
	})
	const byokDelete = opRoute(deps, deleteOrgProviderKeyOp, {
		hasBody: false,
		input: (params) => ({ orgId: params.orgId, provider: params.provider }),
	})
	const getWebhook = opRoute(deps, getWebhookEndpointOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const rotateWebhook = opRoute(deps, createOrRotateWebhookEndpointOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const setWebhookEnabled = opRoute(deps, setWebhookEndpointEnabledOp, {
		hasBody: true,
		bodySchema: SetWebhookEnabledBody,
		input: (params, body) => ({
			agentId: params.agentId,
			enabled:
				body && typeof body === 'object' && 'enabled' in body
					? (body as { enabled: unknown }).enabled
					: undefined,
		}),
	})
	const deleteWebhook = opRoute(deps, deleteWebhookEndpointOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const exportAgent = opRoute(deps, exportAgentOp, {
		hasBody: false,
		input: (params) => ({ agentId: params.agentId }),
	})
	const previewImport = opRoute(deps, previewImportOp, { hasBody: true })
	const importAgent = opRoute(deps, importAgentOp, { hasBody: true })
	const listMembers = opRoute(deps, listMembersAndInvitesOp, { hasBody: false })
	const changeMemberRole = opRoute(deps, changeMemberRoleOp, {
		hasBody: true,
		bodySchema: ChangeMemberRoleBody,
		input: (params, body) => ({
			memberId: params.memberId,
			...(body && typeof body === 'object' ? body : {}),
		}),
	})
	const removeMember = opRoute(deps, removeMemberOp, {
		hasBody: false,
		input: (params) => ({ memberId: params.memberId }),
	})
	const leaveOrganization = opRoute(deps, leaveOrganizationOp, { hasBody: false })
	const createInvite = opRoute(deps, createInviteLinkOp, { hasBody: false })
	const inviteByEmail = opRoute(deps, inviteByEmailOp, {
		hasBody: true,
		bodySchema: InviteByEmailBody,
	})
	const emailSignInSettings = opRoute(deps, getEmailSignInSettingsOp, { hasBody: false })
	const setEmailSignIn = opRoute(deps, setEmailSignInOp, {
		hasBody: true,
		bodySchema: SetEmailSignInBody,
	})
	const revokeInvite = opRoute(deps, revokeInviteOp, {
		hasBody: false,
		input: (params) => ({ invitationId: params.invitationId }),
	})
	const acceptInvite = opRoute(deps, acceptInviteOp, {
		hasBody: false,
		input: (params) => ({ invitationId: params.invitationId }),
	})
	const usageSummary = opRoute(deps, getUsageSummaryOp, {
		hasBody: false,
		querySchema: UsageSummaryInput,
		input: (_params, _body, query) => query,
	})
	const setOrgTimezone = opRoute(deps, setOrgTimezoneOp, { hasBody: true })
	const dailySpend = opRoute(deps, getDailySpendOp, {
		hasBody: false,
		querySchema: DailySpendInput,
		input: (_params, _body, query) => query,
	})
	const ledgerEntries = opRoute(deps, listLedgerEntriesOp, {
		hasBody: false,
		querySchema: UsageEntriesInput,
		input: (_params, _body, query) => query,
	})
	const activity = opRoute(deps, getActivityOp, {
		hasBody: false,
		querySchema: ActivityInput,
		input: (_params, _body, query) => query,
	})
	const adminOrgs = opRoute(deps, listAdminOrgsOp, { hasBody: false })
	const adminReconcileRuns = opRoute(deps, listAdminReconcileRunsOp, { hasBody: false })
	const grantCredits = opRoute(deps, grantCreditsOp, {
		hasBody: true,
		bodySchema: GrantCreditsBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
		}),
	})
	const setOrgCaps = opRoute(deps, setOrgCapsOp, {
		hasBody: true,
		bodySchema: SetOrgCapsBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
		}),
	})
	const setOrgSuspended = opRoute(deps, setOrgSuspendedOp, {
		hasBody: true,
		bodySchema: SetOrgSuspendedBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
		}),
	})
	const setOrgVoice = opRoute(deps, setOrgVoiceOp, {
		hasBody: true,
		bodySchema: SetOrgVoiceBody,
		input: (params, body) => ({
			...(body && typeof body === 'object' ? body : {}),
			orgId: params.orgId,
		}),
	})
	const connectedApps = opRoute(deps, listConnectedAppsOp, { hasBody: false })
	const revokeConnectedApp = opRoute(deps, revokeConnectedAppOp, {
		hasBody: false,
		input: (params) => ({ consentId: params.consentId }),
	})
	const linkedAccounts = opRoute(deps, listLinkedAccountsOp, { hasBody: false })
	const unlinkAccount = opRoute(deps, unlinkAccountOp, {
		hasBody: false,
		input: (params) => ({ accountId: params.accountId }),
	})

	const pushDevices = opRoute(deps, listPushDevicesOp, { hasBody: false })
	const registerPushDevice = opRoute(deps, registerPushDeviceOp, {
		hasBody: true,
		bodySchema: RegisterPushDeviceInput,
	})
	const unregisterPushDevice = opRoute(deps, unregisterPushDeviceOp, {
		hasBody: true,
		bodySchema: UnregisterPushDeviceInput,
	})
	const notificationPreferences = opRoute(deps, getNotificationPreferencesOp, {
		hasBody: false,
	})
	const updateNotificationPreferences = opRoute(deps, updateNotificationPreferencesOp, {
		hasBody: true,
		bodySchema: UpdateNotificationPreferencesInput,
	})
	const pushStatus = opRoute(deps, getPushStatusOp, { hasBody: false })
	const pushSubscribe = opRoute(deps, subscribePushOp, {
		hasBody: true,
		bodySchema: PushSubscriptionInput,
	})
	const pushUnsubscribe = opRoute(deps, unsubscribePushOp, {
		hasBody: true,
		bodySchema: UnsubscribePushInput,
	})
	const pushPreference = opRoute(deps, setPushPreferenceOp, {
		hasBody: true,
		bodySchema: PushPreferenceInput,
	})
	const reportMessage = opRoute(deps, reportMessageOp, {
		hasBody: true,
		bodySchema: ReportMessageInput,
	})
	const openApiDeps: ApiDeps = deps.getOpenApiSpec
		? deps
		: { ...deps, getOpenApiSpec: getHareOpenApiSpec }
	const searchOpenApiQuerySchema = z.object({
		query: SearchOpenApiQuery.shape.query,
		method: SearchOpenApiQuery.shape.method,
		pathPrefix: SearchOpenApiQuery.shape.pathPrefix,
		includeSchemas: z.stringbool().optional(),
		limit: z.coerce.number().int().min(1).max(50).optional(),
	})
	const searchOpenApi = opRoute(openApiDeps, searchOpenApiOp, {
		hasBody: false,
		querySchema: searchOpenApiQuerySchema,
		input: (_params, _body, query) => query,
	})

	return new Elysia({ prefix: '/api/v1', aot: false, adapter: CloudflareAdapter })
		.use(
			openapi({
				documentation: { info: { title: 'Hare API', version: '1.0.0' } },
				mapJsonSchema: { zod: z.toJSONSchema },
			}),
		)
		.onError(({ error, code, set, request, body }) => {
			set.headers['cache-control'] = 'no-store'
			if (error instanceof OperationError) {
				set.status = error.httpStatus
				if (error.headers) {
					for (const [k, v] of Object.entries(error.headers)) {
						set.headers[k] = v
					}
				}
				return { error: error.status, message: error.message }
			}
			if (code === 'VALIDATION') {
				// Elysia's own message carries the rejected value, which may hold a secret: report only what is wrong.
				const message = error.all
					.map((issue) =>
						[issue.path?.replace(/^\//, ''), issue.message ?? 'invalid'].filter(Boolean).join(': '),
					)
					.join('; ')
				if (error.type === 'response') {
					console.error('api/v1 response does not match its schema', message)
					set.status = 500
					return { error: 'INTERNAL_SERVER_ERROR', message: 'Something went wrong.' }
				}
				set.status = 400
				return { error: 'BAD_REQUEST', message: message || 'Invalid request.' }
			}
			// Elysia's dynamic handler (aot: false) rethrows the runtime's own error for an unreadable body, so
			// `code` is not 'PARSE': the body was consumed and nothing came of it.
			if (code === 'PARSE' || (request.bodyUsed && body === undefined)) {
				set.status = 400
				return { error: 'BAD_REQUEST', message: 'Expected a JSON body.' }
			}
			if (code === 'NOT_FOUND') {
				set.status = 404
				return { error: 'NOT_FOUND', message: 'No such route.' }
			}
			// The error's own text can span lines and carry bound values: log a one-line summary first.
			console.error('api/v1', new URL(request.url).pathname, JSON.stringify(describeError(error)))
			if (isTransientDbError(error)) {
				set.status = 503
				set.headers['retry-after'] = '1'
				return {
					error: 'SERVICE_UNAVAILABLE',
					message: 'Hare is briefly unavailable. Try again in a moment.',
				}
			}
			console.error('api/v1', error)
			set.status = 500
			return { error: 'INTERNAL_SERVER_ERROR', message: 'Something went wrong.' }
		})
		.get('/me', me.handler, me.hook)
		.delete('/me', deleteAccount.handler, deleteAccount.hook)
		.get('/landing', landing.handler, landing.hook)
		.get('/sign-in-config', signInConfig.handler, signInConfig.hook)
		.get('/openapi/search', searchOpenApi.handler, searchOpenApi.hook)
		.get('/mcp/catalog', listMcpCatalog.handler, listMcpCatalog.hook)
		.post('/agents/:agentId/connect-token', connectToken.handler, connectToken.hook)
		.post('/agents/:agentId/live/session', createLiveSession.handler, createLiveSession.hook)
		.get('/orgs/:orgId/agents', list.handler, list.hook)
		.get('/orgs/:orgId/agents/archived', listArchived.handler, listArchived.hook)
		.get('/orgs/:orgId/agents/options', options.handler, options.hook)
		.post('/orgs/:orgId/agents', create.handler, create.hook)
		.post('/orgs/:orgId/agents/:agentId/duplicate', duplicate.handler, duplicate.hook)
		.put('/orgs/:orgId/agents/:agentId/paused', setPaused.handler, setPaused.hook)
		.put('/orgs/:orgId/agents/:agentId/archived', setArchived.handler, setArchived.hook)
		.delete('/orgs/:orgId/agents/:agentId', deleteAgent.handler, deleteAgent.hook)
		.get('/orgs/:orgId/agents/:agentId/settings', agentSettings.handler, agentSettings.hook)
		.get('/orgs/:orgId/agents/:agentId/definition', agentDefinition.handler, agentDefinition.hook)
		.get(
			'/orgs/:orgId/agents/:agentId/settings-spec',
			agentSettingsSpec.handler,
			agentSettingsSpec.hook,
		)
		.post('/orgs/:orgId/agents/:agentId/versions', saveVersion.handler, saveVersion.hook)
		.get('/orgs/:orgId/agents/:agentId/versions', listVersions.handler, listVersions.hook)
		.post(
			'/orgs/:orgId/agents/:agentId/versions/restore',
			restoreVersion.handler,
			restoreVersion.hook,
		)
		.get('/orgs/:orgId/agents/:agentId/skills', listSkills.handler, listSkills.hook)
		.put('/orgs/:orgId/agents/:agentId/skills/:slug', saveSkill.handler, saveSkill.hook)
		.delete('/orgs/:orgId/agents/:agentId/skills/:slug', archiveSkill.handler, archiveSkill.hook)
		.post('/orgs/:orgId/agents/:agentId/runs', runAgent.handler, runAgent.hook)
		.get('/orgs/:orgId/agents/:agentId/files', listAgentFiles.handler, listAgentFiles.hook)
		.post(
			'/orgs/:orgId/agents/:agentId/files',
			async ({ request, params, body, set }) => {
				set.headers['cache-control'] = 'no-store'
				const principal = await deps.principal(request)
				const requestOrigin = new URL(request.url).origin
				const contentType = (request.headers.get('content-type') ?? '').toLowerCase()
				if (contentType.includes('multipart/form-data')) {
					const auth = await authorize(deps, principal, { kind: 'org' }, params.orgId)
					if (!auth.principal) throw new OperationError('UNAUTHORIZED', 'Sign in first.')
					let fileEntry: unknown
					let explicitName: string | undefined
					let explicitType: string | undefined
					if (body && typeof body === 'object' && 'file' in body) {
						const record = body as Record<string, unknown>
						fileEntry = record.file
						if (typeof record.filename === 'string') explicitName = record.filename
						if (typeof record.mediaType === 'string') explicitType = record.mediaType
					} else if (!request.bodyUsed) {
						try {
							const form = await request.formData()
							fileEntry = form.get('file')
							const nameField = form.get('filename')
							const typeField = form.get('mediaType')
							if (typeof nameField === 'string') explicitName = nameField
							if (typeof typeField === 'string') explicitType = typeField
						} catch {
							throw new OperationError('BAD_REQUEST', 'Invalid multipart form data.')
						}
					}
					if (!(fileEntry instanceof Blob)) {
						throw new OperationError('BAD_REQUEST', 'Upload a file in the "file" form field.')
					}
					if (fileEntry.size > MAX_ATTACHMENT_BYTES) {
						throw new OperationError(
							'BAD_REQUEST',
							`File exceeds the ${formatAttachmentSize(MAX_ATTACHMENT_BYTES)} limit.`,
						)
					}
					const filename =
						explicitName?.trim() ||
						('name' in fileEntry && typeof fileEntry.name === 'string' && fileEntry.name.trim()
							? fileEntry.name
							: 'attachment')
					const declaredMediaType = explicitType?.trim() || fileEntry.type || ''
					const bytes = new Uint8Array(await fileEntry.arrayBuffer())
					return uploadAgentFileBytes({
						ctx: { ...deps, ...auth, principal: auth.principal },
						agentId: params.agentId,
						filename,
						declaredMediaType,
						bytes,
						origin: requestOrigin,
					})
				}
				return invoke(
					uploadAgentFileOp,
					{ ...deps, webhookBaseUrl: deps.webhookBaseUrl || requestOrigin },
					principal,
					{
						...(body && typeof body === 'object' ? body : {}),
						agentId: params.agentId,
					},
					params.orgId,
				)
			},
			{
				response: UploadAgentFileOutput,
				detail: { summary: uploadAgentFileOp.summary, operationId: uploadAgentFileOp.name },
			},
		)
		.get(
			'/orgs/:orgId/agents/:agentId/files/:fileId',
			async ({ request, params, set }) => {
				set.headers['cache-control'] = 'private, no-store'
				const principal = await deps.principal(request)
				const auth = await authorize(deps, principal, { kind: 'org' }, params.orgId)
				if (!auth.principal) throw new OperationError('UNAUTHORIZED', 'Sign in first.')
				const { meta, bytes } = await downloadAgentFileBytes({
					ctx: { ...deps, ...auth, principal: auth.principal },
					agentId: params.agentId,
					fileId: params.fileId,
				})
				const forceDownload = new URL(request.url).searchParams.get('download') === '1'
				return new Response(new Uint8Array(bytes), {
					status: 200,
					headers: {
						'content-type': meta.mediaType,
						'content-disposition': contentDispositionHeader({
							filename: meta.filename,
							mediaType: meta.mediaType,
							forceDownload,
						}),
						'content-length': String(bytes.byteLength),
						'x-content-type-options': 'nosniff',
						'content-security-policy': "default-src 'none'; sandbox",
						'cross-origin-resource-policy': 'same-origin',
						'cache-control': 'private, no-store',
					},
				})
			},
			{
				detail: {
					summary: 'Download a file attached to an agent thread',
					operationId: 'downloadAgentFile',
				},
			},
		)
		.delete(
			'/orgs/:orgId/agents/:agentId/files/:fileId',
			deleteAgentFile.handler,
			deleteAgentFile.hook,
		)
		.post(
			'/orgs/:orgId/agents/:agentId/workflow-runs',
			startWorkflowRun.handler,
			startWorkflowRun.hook,
		)
		.get(
			'/orgs/:orgId/agents/:agentId/workflow-runs',
			listWorkflowRuns.handler,
			listWorkflowRuns.hook,
		)
		.get(
			'/orgs/:orgId/agents/:agentId/workflow-runs/:runId',
			getWorkflowRun.handler,
			getWorkflowRun.hook,
		)
		.post(
			'/orgs/:orgId/agents/:agentId/workflow-runs/:runId/cancel',
			cancelWorkflowRun.handler,
			cancelWorkflowRun.hook,
		)
		.post(
			'/orgs/:orgId/agents/:agentId/workflow-runs/:runId/approvals/:stepId',
			decideWorkflowApproval.handler,
			decideWorkflowApproval.hook,
		)
		.get(
			'/orgs/:orgId/agents/:agentId/mcp-connections',
			mcpConnections.handler,
			mcpConnections.hook,
		)
		.get(
			'/orgs/:orgId/agents/:agentId/mcp-servers/:serverName/secret',
			mcpSecretStatus.handler,
			mcpSecretStatus.hook,
		)
		.put(
			'/orgs/:orgId/agents/:agentId/mcp-servers/:serverName/secret',
			setMcpSecret.handler,
			setMcpSecret.hook,
		)
		.delete(
			'/orgs/:orgId/agents/:agentId/mcp-servers/:serverName/secret',
			clearMcpSecret.handler,
			clearMcpSecret.hook,
		)
		.get('/orgs/:orgId/provider-keys', byokList.handler, byokList.hook)
		.put('/orgs/:orgId/provider-keys/:provider', byokAdd.handler, byokAdd.hook)
		.post('/orgs/:orgId/provider-keys/:provider/rotate', byokRotate.handler, byokRotate.hook)
		.post('/orgs/:orgId/provider-keys/:provider/test', byokTest.handler, byokTest.hook)
		.post('/orgs/:orgId/provider-keys/:provider/check', byokCheck.handler, byokCheck.hook)
		.get('/orgs/:orgId/provider-keys/:provider/models', byokModels.handler, byokModels.hook)
		.delete('/orgs/:orgId/provider-keys/:provider', byokDelete.handler, byokDelete.hook)
		.get('/orgs/:orgId/agents/:agentId/webhook', getWebhook.handler, getWebhook.hook)
		.post('/orgs/:orgId/agents/:agentId/webhook', rotateWebhook.handler, rotateWebhook.hook)
		.patch(
			'/orgs/:orgId/agents/:agentId/webhook',
			setWebhookEnabled.handler,
			setWebhookEnabled.hook,
		)
		.delete('/orgs/:orgId/agents/:agentId/webhook', deleteWebhook.handler, deleteWebhook.hook)
		.get('/orgs/:orgId/agents/:agentId/export', exportAgent.handler, exportAgent.hook)
		.post('/orgs/:orgId/agents/import/preview', previewImport.handler, previewImport.hook)
		.post('/orgs/:orgId/agents/import', importAgent.handler, importAgent.hook)
		.get('/orgs/:orgId/members', listMembers.handler, listMembers.hook)
		.patch('/orgs/:orgId/members/:memberId', changeMemberRole.handler, changeMemberRole.hook)
		.delete('/orgs/:orgId/members/:memberId', removeMember.handler, removeMember.hook)
		.post('/orgs/:orgId/leave', leaveOrganization.handler, leaveOrganization.hook)
		.get('/orgs/:orgId/activity', activity.handler, activity.hook)
		.get('/orgs/:orgId/usage', usageSummary.handler, usageSummary.hook)
		.patch('/orgs/:orgId/usage/timezone', setOrgTimezone.handler, setOrgTimezone.hook)
		.get('/orgs/:orgId/usage/daily', dailySpend.handler, dailySpend.hook)
		.get('/orgs/:orgId/usage/ledger', ledgerEntries.handler, ledgerEntries.hook)
		.get(
			'/admin/me',
			async ({ request, set }) => {
				set.headers['cache-control'] = 'no-store'
				const principal = await deps.principal(request)
				if (!principal) return { isPlatformAdmin: false }
				return { isPlatformAdmin: await principal.isPlatformAdmin() }
			},
			{
				response: IsPlatformAdminOutput,
				detail: {
					summary: 'Check whether the caller is a platform admin',
					operationId: 'isPlatformAdmin',
				},
			},
		)
		.get('/me/connected-apps', connectedApps.handler, connectedApps.hook)
		.delete('/me/connected-apps/:consentId', revokeConnectedApp.handler, revokeConnectedApp.hook)
		.get('/me/linked-accounts', linkedAccounts.handler, linkedAccounts.hook)
		.delete('/me/linked-accounts/:accountId', unlinkAccount.handler, unlinkAccount.hook)
		.get('/admin/orgs', adminOrgs.handler, adminOrgs.hook)
		.get('/admin/reconcile-runs', adminReconcileRuns.handler, adminReconcileRuns.hook)
		.post('/admin/orgs/:orgId/grant', grantCredits.handler, grantCredits.hook)
		.patch('/admin/orgs/:orgId/caps', setOrgCaps.handler, setOrgCaps.hook)
		.patch('/admin/orgs/:orgId/status', setOrgSuspended.handler, setOrgSuspended.hook)
		.patch('/admin/orgs/:orgId/voice', setOrgVoice.handler, setOrgVoice.hook)
		.get('/admin/email-sign-in', emailSignInSettings.handler, emailSignInSettings.hook)
		.patch('/admin/email-sign-in', setEmailSignIn.handler, setEmailSignIn.hook)
		.get('/me/push-devices', pushDevices.handler, pushDevices.hook)
		.post('/me/push-devices', registerPushDevice.handler, registerPushDevice.hook)
		.delete('/me/push-devices', unregisterPushDevice.handler, unregisterPushDevice.hook)
		.get(
			'/me/notification-preferences',
			notificationPreferences.handler,
			notificationPreferences.hook,
		)
		.put(
			'/me/notification-preferences',
			updateNotificationPreferences.handler,
			updateNotificationPreferences.hook,
		)
		.get('/push', pushStatus.handler, pushStatus.hook)
		.post('/push/subscriptions', pushSubscribe.handler, pushSubscribe.hook)
		.delete('/push/subscriptions', pushUnsubscribe.handler, pushUnsubscribe.hook)
		.patch('/push/preferences', pushPreference.handler, pushPreference.hook)
		.post('/reports', reportMessage.handler, reportMessage.hook)
		.post('/orgs/:orgId/invites', createInvite.handler, createInvite.hook)
		.post('/orgs/:orgId/invites/email', inviteByEmail.handler, inviteByEmail.hook)
		.delete('/orgs/:orgId/invites/:invitationId', revokeInvite.handler, revokeInvite.hook)
		.get(
			'/invites/:invitationId',
			async ({ params, set }) => {
				set.headers['cache-control'] = 'no-store'
				const info = await getInviteInfo({ db: deps.db, invitationId: params.invitationId })
				if (!info) throw new OperationError('NOT_FOUND', 'Invitation not found.')
				return info
			},
			{
				response: InviteInfoOutput,
				detail: { summary: 'Look up invite link status', operationId: 'getInviteInfo' },
			},
		)
		.post('/invites/:invitationId/accept', acceptInvite.handler, acceptInvite.hook)
		.post(
			'/invites/:invitationId/cookie',
			async ({ params, request, set }) => {
				set.headers['cache-control'] = 'no-store'
				const info = await getInviteInfo({ db: deps.db, invitationId: params.invitationId })
				if (!info?.valid) throw new OperationError('BAD_REQUEST', 'This invite link is not valid.')
				set.headers['set-cookie'] = inviteCookieHeader(
					request,
					encodeURIComponent(params.invitationId),
					900,
				)
				return { ok: true }
			},
			{
				response: OkOutput,
				detail: {
					summary: 'Store invite id in an HttpOnly cookie for sign-in',
					operationId: 'setInviteCookie',
				},
			},
		)
		.delete(
			'/invites/cookie',
			({ request, set }) => {
				set.headers['cache-control'] = 'no-store'
				set.headers['set-cookie'] = inviteCookieHeader(request, '', 0)
				return { ok: true }
			},
			{
				response: OkOutput,
				detail: { summary: 'Clear the invite HttpOnly cookie', operationId: 'clearInviteCookie' },
			},
		)
}

export type Api = ReturnType<typeof createApi>

let cachedOpenApiSpecPromise: Promise<Record<string, unknown>> | null = null

/** Returns Hare's generated OpenAPI 3.x document, cached per isolate. */
export function getHareOpenApiSpec(): Promise<Record<string, unknown>> {
	if (!cachedOpenApiSpecPromise) {
		cachedOpenApiSpecPromise = (async () => {
			const api = createApi({
				db: {} as never,
				principal: async () => null,
			})
			const res = await api.handle(new Request('https://hare.local/api/v1/openapi/json'))
			if (!res.ok) {
				cachedOpenApiSpecPromise = null
				throw new Error(`Failed to generate OpenAPI spec: HTTP ${res.status}`)
			}
			return (await res.json()) as Record<string, unknown>
		})()
	}
	return cachedOpenApiSpecPromise
}
