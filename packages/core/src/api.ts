// Elysia HTTP API generated from @hare/core operations, targeting Cloudflare Workers (aot: false).
import { openapi } from '@elysiajs/openapi'
import { Elysia } from 'elysia'
import { CloudflareAdapter } from 'elysia/adapter/cloudflare-worker'
import * as z from 'zod'
import { createAgentOp, listAgentsOp, newAgentOptionsOp } from './agents'
import {
	invoke,
	type Operation,
	type OperationDeps,
	OperationError,
	type Principal,
} from './operation'

export interface ApiDeps extends OperationDeps {
	principal: (request: Request) => Promise<Principal | null>
}

function opRoute<TInput extends z.ZodTypeAny, TOutput extends z.ZodTypeAny, TResult>(
	deps: ApiDeps,
	op: Operation<TInput, TOutput, TResult>,
	opts: { hasBody: boolean },
) {
	return {
		handler: async (ctx: {
			request: Request
			params: { orgId?: string }
			body?: unknown
			set: { headers: Record<string, string | number | undefined> }
		}) => {
			ctx.set.headers['cache-control'] = 'no-store'
			const principal = await deps.principal(ctx.request)
			return invoke(op, deps, principal, opts.hasBody ? ctx.body : undefined, ctx.params.orgId)
		},
		hook: {
			...(opts.hasBody ? { body: op.input } : {}),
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
	const list = opRoute(deps, listAgentsOp, { hasBody: false })
	const options = opRoute(deps, newAgentOptionsOp, { hasBody: false })
	const create = opRoute(deps, createAgentOp, { hasBody: true })

	return new Elysia({ prefix: '/api/v1', aot: false, adapter: CloudflareAdapter })
		.use(
			openapi({
				documentation: { info: { title: 'Hare API', version: '1.0.0' } },
				mapJsonSchema: { zod: z.toJSONSchema },
			}),
		)
		.onError(({ error, code, set }) => {
			set.headers['cache-control'] = 'no-store'
			if (error instanceof OperationError) {
				set.status = error.httpStatus
				return { error: error.status, message: error.message }
			}
			if (code === 'VALIDATION') {
				set.status = 400
				return {
					error: 'BAD_REQUEST',
					message: error instanceof Error ? error.message : 'Invalid request.',
				}
			}
			if (code === 'PARSE') {
				set.status = 400
				return { error: 'BAD_REQUEST', message: 'Expected a JSON body.' }
			}
			if (code === 'NOT_FOUND') {
				set.status = 404
				return { error: 'NOT_FOUND', message: 'No such route.' }
			}
			console.error('api/v1', error)
			set.status = 500
			return { error: 'INTERNAL_SERVER_ERROR', message: 'Something went wrong.' }
		})
		.get('/orgs/:orgId/agents', list.handler, list.hook)
		.get('/orgs/:orgId/agents/options', options.handler, options.hook)
		.post('/orgs/:orgId/agents', create.handler, create.hook)
}

export type Api = ReturnType<typeof createApi>
