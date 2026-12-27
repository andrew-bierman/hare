// Inbound Standard Webhooks handler for `/hooks/agents/:agentId/:endpointId`.
// Verifies body size, endpoint/org binding, AES-256-GCM secret, Standard Webhooks signature,
// and replay idempotency in D1 before waking the target user's HareChat main thread.
import {
	createDb,
	getWebhookEndpointById,
	hasMemberAccess,
	hasWebhookDelivery,
	loadAgentTurn,
	loadMemberAccess,
	recordWebhookDelivery,
	updateWebhookEndpointStatus,
} from '@hare/data'
import {
	decryptWebhookSecret,
	enforceRateLimit,
	verifyStandardWebhook,
	WEBHOOK_MAX_BODY_BYTES,
	webhookSecretAad,
} from '@hare/kit'

export interface WebhookSecrets {
	WEBHOOK_KEK?: string
}

const HOOK_PATH = /^\/hooks\/agents\/([^/]+)\/([^/]+)$/
const HANDOFF_RETRY_AFTER_SECONDS = 5
const decoder = new TextDecoder()

function json(
	status: number,
	body: Record<string, unknown>,
	headers?: Record<string, string>,
): Response {
	return Response.json(body, {
		status,
		headers: { 'cache-control': 'no-store', ...headers },
	})
}

/**
 * Reads a request body up to `maxBytes`. Rejects oversized payloads even when
 * `Content-Length` is missing or spoofed.
 */
async function readBoundedBody(request: Request, maxBytes: number): Promise<string | null> {
	const contentLength = request.headers.get('content-length')
	if (contentLength) {
		const declared = Number.parseInt(contentLength, 10)
		if (Number.isFinite(declared) && declared > maxBytes) return null
	}
	if (!request.body) return ''
	const reader = request.body.getReader()
	const chunks: Uint8Array[] = []
	let total = 0
	try {
		while (true) {
			const { done, value } = await reader.read()
			if (done) break
			total += value.byteLength
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined)
				return null
			}
			chunks.push(value)
		}
	} finally {
		reader.releaseLock()
	}
	const combined = new Uint8Array(total)
	let offset = 0
	for (const chunk of chunks) {
		combined.set(chunk, offset)
		offset += chunk.byteLength
	}
	return decoder.decode(combined)
}

/** Handles `/hooks/agents/:agentId/:endpointId`. Returns `null` for non-webhook paths. */
export async function handleWebhookRequest(
	request: Request,
	env: Env & WebhookSecrets,
	options?: { nowMs?: number },
): Promise<Response | null> {
	const pathname = new URL(request.url).pathname
	const match = HOOK_PATH.exec(pathname)
	if (!match) return null

	if (request.method !== 'POST') {
		return json(405, { error: 'METHOD_NOT_ALLOWED', message: 'Use POST.' })
	}

	const ipLimited = await enforceRateLimit({ request, env, bucket: 'webhook' })
	if (ipLimited) return ipLimited

	const kek = env.WEBHOOK_KEK?.trim()
	if (!kek) {
		return json(503, { error: 'UNAVAILABLE', message: 'Webhooks are not configured.' })
	}

	let agentId: string
	let endpointId: string
	try {
		agentId = decodeURIComponent(match[1] ?? '')
		endpointId = decodeURIComponent(match[2] ?? '')
	} catch {
		return json(400, { error: 'BAD_REQUEST', message: 'Malformed webhook path.' })
	}
	if (!agentId || !endpointId) {
		return json(404, { error: 'NOT_FOUND', message: 'Webhook endpoint not found.' })
	}

	const body = await readBoundedBody(request, WEBHOOK_MAX_BODY_BYTES)
	if (body === null) {
		return json(413, { error: 'PAYLOAD_TOO_LARGE', message: 'Webhook body exceeds limit.' })
	}

	const db = createDb(env.DB)
	const endpoint = await getWebhookEndpointById(db, { agentId, endpointId })
	if (!endpoint || !endpoint.enabled) {
		return json(404, { error: 'NOT_FOUND', message: 'Webhook endpoint not found.' })
	}

	const endpointLimited = await enforceRateLimit({
		request,
		env,
		bucket: 'webhook',
		resourceId: endpoint.id,
	})
	if (endpointLimited) return endpointLimited

	// Defense in depth: verify the agent still exists, is active, and belongs to the endpoint's org. The
	// target member's access is read with it and acted on once the signature has verified.
	const [agent, access] = await Promise.all([
		loadAgentTurn(db, endpoint.agentId),
		loadMemberAccess(db, { agentId: endpoint.agentId, userId: endpoint.targetUserId }),
	])
	if (!agent) {
		return json(404, { error: 'NOT_FOUND', message: 'Webhook endpoint not found.' })
	}
	if (agent.organizationId !== endpoint.organizationId) {
		return json(403, { error: 'FORBIDDEN', message: 'Organization mismatch.' })
	}
	if (agent.status === 'suspended') {
		return json(403, { error: 'FORBIDDEN', message: 'Agent is suspended.' })
	}

	let secret: string
	try {
		secret = await decryptWebhookSecret({
			kek,
			ciphertext: endpoint.secretCiphertext,
			iv: endpoint.secretIv,
			aad: webhookSecretAad({
				organizationId: endpoint.organizationId,
				agentId: endpoint.agentId,
				endpointId: endpoint.id,
			}),
		})
	} catch {
		return json(500, { error: 'INTERNAL_SERVER_ERROR', message: 'Could not verify webhook.' })
	}

	const nowMs = options?.nowMs ?? Date.now()
	const nowDate = new Date(nowMs)
	const verified = await verifyStandardWebhook({
		headers: request.headers,
		body,
		secrets: [secret],
		nowSec: Math.floor(nowMs / 1000),
	})
	if (!verified.ok) {
		await updateWebhookEndpointStatus(db, {
			endpointId: endpoint.id,
			status: 'rejected',
			receivedAt: nowDate,
		})
		return json(401, { error: 'UNAUTHORIZED', message: 'Invalid webhook signature.' })
	}

	// Only a verified sender learns this. Terminal, not a retryable 503: deliveries to a member who lost
	// access should stop, and the endpoint's status shows its owner that they were refused.
	if (!hasMemberAccess(access)) {
		await updateWebhookEndpointStatus(db, {
			endpointId: endpoint.id,
			status: 'rejected',
			receivedAt: nowDate,
		})
		return json(403, { error: 'FORBIDDEN', message: 'Target member no longer has access.' })
	}

	if (
		await hasWebhookDelivery(db, {
			endpointId: endpoint.id,
			webhookId: verified.webhookId,
		})
	) {
		await updateWebhookEndpointStatus(db, {
			endpointId: endpoint.id,
			status: 'duplicate',
			receivedAt: nowDate,
		})
		return json(200, { ok: true, status: 'duplicate' })
	}

	const doName = `${endpoint.agentId}.${endpoint.targetUserId}`
	const stub = env.HareChat.get(env.HareChat.idFromName(doName))
	let result: { status: 'queued' | 'held' }
	try {
		result = await stub.handleEvent({
			webhookId: verified.webhookId,
			timestamp: verified.timestamp,
			body,
			orgId: endpoint.organizationId,
		})
	} catch (error) {
		// Hand off before recording the delivery: an event whose handoff failed must stay retryable.
		console.error('Handing off webhook event failed', error)
		return json(
			503,
			{ error: 'UNAVAILABLE', message: 'Could not hand off webhook event; retry shortly.' },
			{ 'retry-after': String(HANDOFF_RETRY_AFTER_SECONDS) },
		)
	}

	const isNew = await recordWebhookDelivery(db, {
		endpointId: endpoint.id,
		webhookId: verified.webhookId,
		receivedAt: nowDate,
	})
	if (!isNew) {
		await updateWebhookEndpointStatus(db, {
			endpointId: endpoint.id,
			status: 'duplicate',
			receivedAt: nowDate,
		})
		return json(200, { ok: true, status: 'duplicate' })
	}

	await updateWebhookEndpointStatus(db, {
		endpointId: endpoint.id,
		status: 'accepted',
		receivedAt: nowDate,
	})
	return json(202, { ok: true, status: result.status })
}
