// Core operations layer: framework-agnostic authorization, validation, and typed errors.
import type { TurnSubrequestBudget } from '@hare/definition'
import type { Db } from '@hare/data'
import { member } from '@hare/data/auth-schema'
import type {
	Capability,
	DecideWorkflowApprovalRpcInput,
	ListWorkflowRunsRpcInput,
	McpServerConnection,
	StartWorkflowRunRpcInput,
	WorkflowRunRpcInput,
	WorkflowRunSummary,
	WorkflowRunView,
} from '@hare/definition'
import type { HareMode, ModelSearch } from '@hare/kit'
import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'

export type OperationErrorStatus =
	| 'BAD_REQUEST'
	| 'UNAUTHORIZED'
	| 'PAYMENT_REQUIRED'
	| 'FORBIDDEN'
	| 'NOT_FOUND'
	| 'CONFLICT'
	| 'TOO_MANY_REQUESTS'

export const OPERATION_ERROR_HTTP: Record<OperationErrorStatus, number> = {
	BAD_REQUEST: 400,
	UNAUTHORIZED: 401,
	PAYMENT_REQUIRED: 402,
	FORBIDDEN: 403,
	NOT_FOUND: 404,
	CONFLICT: 409,
	TOO_MANY_REQUESTS: 429,
}

export class OperationError extends Error {
	readonly status: OperationErrorStatus
	readonly httpStatus: number
	readonly headers?: Readonly<Record<string, string>>

	constructor(
		status: OperationErrorStatus,
		message: string,
		headers?: Readonly<Record<string, string>>,
	) {
		super(message)
		this.name = 'OperationError'
		this.status = status
		this.httpStatus = OPERATION_ERROR_HTTP[status]
		this.headers = headers
	}
}

import type { ProviderFetch } from './byok-endpoint'
import type { OrgRole } from './schemas'

export type { OrgRole }

export interface Principal {
	user: { id: string; name: string; email: string; image: string | null }
	/** Active organization from the session, when available (omitted for user-scoped bearer tokens). */
	activeOrganizationId?: string | null
	/** When a token is bound to a single organization (e.g. MCP OAuth consent), org ops must match it. */
	scopedOrganizationId?: string | null
	/** Granted OAuth scopes when authenticated via a scoped bearer token. */
	scopes?: ReadonlySet<string>
	/** Asked only by platform-admin operations, so other requests skip the lookup. */
	isPlatformAdmin: () => Promise<boolean>
}

export type Permission =
	| { kind: 'public' }
	| { kind: 'user' }
	| { kind: 'org'; roles?: OrgRole[] }
	| { kind: 'platformAdmin' }

/** Stored chat attachment metadata returned by upload and list operations. */
export interface AgentFileMeta {
	id: string
	filename: string
	mediaType: string
	size: number
	url: string
	workspacePath: string
	createdAt: string
}

/** Chat attachment store backed by the member's agent instance (implemented by hare-web via HARE_AGENTS). */
export interface AgentFileStore {
	upload: (input: {
		orgId: string
		agentId: string
		userId: string
		filename: string
		mediaType: string
		bytes: Uint8Array
		origin: string
	}) => Promise<AgentFileMeta>
	download: (input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}) => Promise<{ meta: AgentFileMeta; bytes: Uint8Array } | null>
	list: (input: {
		orgId: string
		agentId: string
		userId: string
		origin: string
	}) => Promise<AgentFileMeta[]>
	delete: (input: {
		orgId: string
		agentId: string
		userId: string
		fileId: string
	}) => Promise<{ deleted: boolean; id: string }>
}

/** File part passed into `runAgent` (e.g. HTTP-only clients or API runs with attachments). */
export interface RunAgentFile {
	url: string
	mediaType: string
	filename?: string
}

/** Workflow runs in one member's own agent instance (implemented by hare-web via HARE_AGENTS). */
export interface WorkflowRunner {
	start: (input: StartWorkflowRunRpcInput) => Promise<WorkflowRunView>
	list: (input: ListWorkflowRunsRpcInput) => Promise<WorkflowRunSummary[]>
	get: (input: WorkflowRunRpcInput) => Promise<WorkflowRunView>
	cancel: (input: WorkflowRunRpcInput) => Promise<WorkflowRunView>
	decideApproval: (input: DecideWorkflowApprovalRpcInput) => Promise<WorkflowRunView>
}

/** A refresh token Apple issued, and which of Hare's two Apple clients it belongs to. */
export type AppleToken = { client: 'app' | 'web'; refreshToken: string }
/** A sign-in that was just unlinked. `accountId` is the provider's id for the person. */
export type UnlinkedAccount = { userId: string; accountId: string; refreshToken?: string | null }

export interface OperationDeps {
	db: Db
	ai?: ModelSearch
	background?: (promise: Promise<unknown>) => void
	live?: ReadonlySet<Capability>
	/** Configured hosts (or URL origins) hare owns, plus request host, blocked as MCP URLs. */
	hareHosts?: readonly string[]
	/** Base64-encoded 32-byte AES-256-GCM key used to envelope-encrypt inbound webhook secrets. */
	webhookKek?: string
	/** Base64-encoded 32-byte AES-256-GCM key for MCP header secrets; falls back to `webhookKek`. */
	mcpSecretKek?: string
	/** Base64-encoded 32-byte AES-256-GCM key for BYOK provider keys; falls back to `webhookKek`. */
	byokKek?: string
	/**
	 * Outbound fetch for provider checks (the BYOK key probe and model list); the global `fetch` when omitted.
	 * Model pickers read live lists only through it, so without it they offer just the models Hare names.
	 */
	fetch?: ProviderFetch
	/** Public origin used to construct displayed inbound webhook URLs. */
	webhookBaseUrl?: string
	mode?: HareMode
	/** Whether the public landing page shows pricing (env.HARE_LAUNCHED === 'true'). */
	launched?: boolean
	/** VAPID public key (base64url) for Web Push; absent when push is not configured. */
	vapidPublicKey?: string
	/** Non-secret sign-in configuration flags. */
	signInConfig?: {
		mode: 'hosted' | 'self'
		githubConfigured: boolean
		appleConfigured: boolean
		emailPasswordEnabled: boolean
	}
	/**
	 * Sends a short message with one link; absent when this deployment cannot send mail. Throws
	 * OperationError when the send is refused.
	 */
	sendLinkMail?: (mail: {
		to: string
		subject: string
		intro: string
		linkLabel: string
		url: string
		outro: string
	}) => Promise<void>
	/** Sign-in by emailed link: its effective state, and the platform admin's switch. */
	emailSignIn?: {
		status: () => Promise<{
			enabled: boolean
			switchOn: boolean
			available: boolean
			canSwitch: boolean
			linkMinutes: number
		}>
		setSwitch: (on: boolean) => Promise<void>
	}
	/** Signs a connect token for a verified org member (implemented by hare-web using Better Auth). */
	signConnectToken?: (options: {
		userId: string
		organizationId: string
		agentId: string
		mode?: HareMode
	}) => Promise<{ token: string; agent: 'hare-chat'; name: string }>
	/** Optional fetch override for live session token / SDP exchange tests. */
	liveFetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
	/**
	 * Reads one member's connection to each of an agent's MCP servers from that member's own agent
	 * instance (implemented by hare-web via HARE_AGENTS).
	 */
	readMcpConnections?: (input: {
		orgId: string
		agentId: string
		userId: string
	}) => Promise<{ servers: McpServerConnection[] }>
	/** Runs one non-chat turn on an agent (implemented by hare-web via HARE_AGENTS). */
	runAgent?: (input: {
		orgId: string
		agentId: string
		userId: string
		prompt: string
		files?: readonly RunAgentFile[]
		thread?: 'isolated' | 'main'
		idempotencyKey?: string
	}) => Promise<{
		requestId: string
		status: string
		text: string
		output: unknown | null
		model: string | null
		answeredBy: string | null
		fallback: boolean
		costMicroUsd: number
	}>
	files?: AgentFileStore
	workflows?: WorkflowRunner
	/** The per-turn budget `hare-agents` runs with; only that Worker's env knows it. */
	readSubrequestBudget?: () => Promise<TurnSubrequestBudget | null>
	/** Returns Hare's OpenAPI document for the `searchOpenApi` discovery operation. */
	getOpenApiSpec?: () => Promise<Record<string, unknown>>
	/**
	 * Destroys every member's Durable Object instance for an agent (implemented by hare-web via
	 * HARE_AGENTS), so schedules, reminders, sub-agents, voice sessions and workspace files stop.
	 * Absent in tests that only exercise the D1 row.
	 */
	destroyAgentInstances?: (input: {
		orgId: string
		agentId: string
	}) => Promise<{ destroyed: number }>
	/**
	 * Destroys the named Durable Object instances (implemented by hare-web via HARE_AGENTS) and takes them off
	 * the `agent_instances` list. Throws when any is left.
	 */
	destroyInstances?: (input: { names: string[] }) => Promise<{ destroyed: number }>
	/** Asks Apple to end Hare's access to an Apple Account. True only when it confirmed every token. */
	revokeAppleTokens?: (tokens: AppleToken[]) => Promise<boolean>
	/** Ends Hare's grant at GitHub for the person whose token this is. Throws when GitHub did not. */
	revokeGithubGrant?: (accessToken: string) => Promise<void>
	/** Ends Hare's access at Apple once an Apple sign-in is unlinked; what is left waits for account deletion. */
	endUnlinkedAppleAccess?: (unlinked: UnlinkedAccount) => Promise<void>
	now?: () => number
}

interface PublicOperationContext extends OperationDeps {
	principal: Principal | null
	org?: { id: string; role: OrgRole }
}

export interface OperationContext extends OperationDeps {
	principal: Principal
	org?: { id: string; role: OrgRole }
}

type ContextFor<TPermission extends Permission> = TPermission extends { kind: 'public' }
	? PublicOperationContext
	: OperationContext

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface OperationHttp {
	method: HttpMethod
	path: string
}

export interface Operation<
	TInput extends z.ZodTypeAny = z.ZodTypeAny,
	TOutput extends z.ZodTypeAny = z.ZodTypeAny,
	TResult = z.infer<TOutput>,
	TPermission extends Permission = Permission,
> {
	name: string
	summary: string
	permission: TPermission
	/** Whether the operation mutates state or mints credentials. */
	mutates: boolean
	/** HTTP method and path under `/api/v1`. */
	http: OperationHttp
	input: TInput
	output?: TOutput
	run: (ctx: ContextFor<TPermission>, input: z.infer<TInput>) => Promise<TResult>
}

export function defineOperation<
	TInput extends z.ZodTypeAny,
	TOutput extends z.ZodTypeAny = z.ZodTypeAny,
	TResult = z.infer<TOutput>,
	TPermission extends Permission = Permission,
>(op: Operation<TInput, TOutput, TResult, TPermission>) {
	return op
}

/**
 * Refuses an org-restricted token that names another org. `authorize` does this for `org` operations; a
 * `user` operation that resolves an org from its input calls it once the org is known.
 */
export function assertOrganizationScope(principal: Principal, organizationId: string) {
	if (principal.scopedOrganizationId && organizationId !== principal.scopedOrganizationId) {
		throw new OperationError(
			'FORBIDDEN',
			'This token is restricted to its authorized organization.',
		)
	}
}

export async function authorize(
	deps: Pick<OperationDeps, 'db'>,
	principal: Principal | null,
	permission: Permission,
	orgId?: string,
): Promise<{ principal: Principal | null; org?: { id: string; role: OrgRole } }> {
	if (permission.kind === 'public') return { principal }
	if (!principal) throw new OperationError('UNAUTHORIZED', 'Sign in first.')
	if (permission.kind === 'user') return { principal }
	if (permission.kind === 'platformAdmin') {
		if (!(await principal.isPlatformAdmin()))
			throw new OperationError('FORBIDDEN', 'Platform admins only.')
		return { principal }
	}
	if (!orgId) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	assertOrganizationScope(principal, orgId)
	const [row] = await deps.db
		.select({ role: member.role })
		.from(member)
		.where(and(eq(member.userId, principal.user.id), eq(member.organizationId, orgId)))
		.limit(1)
	if (!row) throw new OperationError('FORBIDDEN', 'Not a member of this organization.')
	const role = row.role as OrgRole
	if (permission.roles && !permission.roles.includes(role))
		throw new OperationError('FORBIDDEN', 'Your role cannot do this.')
	return { principal, org: { id: orgId, role } }
}

export async function invoke<
	TInput extends z.ZodTypeAny,
	TOutput extends z.ZodTypeAny,
	TResult,
	TPermission extends Permission = Permission,
>(
	op: Operation<TInput, TOutput, TResult, TPermission>,
	deps: OperationDeps,
	principal: Principal | null,
	rawInput: unknown,
	orgId?: string,
): Promise<TResult> {
	// Authorize first: callers without access learn nothing about the input schema.
	const auth = await authorize(deps, principal, op.permission, orgId)
	const parsed = op.input.safeParse(rawInput)
	if (!parsed.success) {
		const message = parsed.error.issues.map((i) => i.message).join('; ') || 'Invalid input.'
		throw new OperationError('BAD_REQUEST', message)
	}
	return op.run({ ...deps, ...auth } as ContextFor<TPermission>, parsed.data)
}
