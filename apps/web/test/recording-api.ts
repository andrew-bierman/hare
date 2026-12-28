// Test double for the Eden `/api/v1` client: records each chained call and answers through a responder.

export type RecordedApiCall = {
	path: unknown[]
	method: 'get' | 'post' | 'put' | 'patch' | 'delete'
	arg: unknown
}

export type RecordedApiResponse = {
	data?: unknown
	error?: unknown
	status?: number
}

export type ApiResponder = (
	call: RecordedApiCall,
) => RecordedApiResponse | Promise<RecordedApiResponse>

export interface RecordingApiClient {
	v1: unknown
	calls: RecordedApiCall[]
	respond(responder: ApiResponder): void
	reset(): void
}

const TERMINAL_METHODS = new Set<RecordedApiCall['method']>([
	'get',
	'post',
	'put',
	'patch',
	'delete',
])
const OK = { data: { ok: true }, error: null, status: 200 }

/** Builds a callable proxy matching Eden's chained `v1.orgs(...).agents(...)` shape. */
export function createRecordingApiClient(): RecordingApiClient {
	const calls: RecordedApiCall[] = []
	let responder: ApiResponder = () => OK

	const record = (path: unknown[], method: RecordedApiCall['method'], arg: unknown) => {
		const call: RecordedApiCall = { path, method, arg }
		calls.push(call)
		return responder(call)
	}

	const makeProxy = (path: unknown[]): unknown => {
		const target = () => {}
		return new Proxy(target, {
			get(_target, prop) {
				if (prop === 'then') return undefined
				if (typeof prop !== 'string') return undefined
				if (TERMINAL_METHODS.has(prop as RecordedApiCall['method'])) {
					return (arg?: unknown) => record(path, prop as RecordedApiCall['method'], arg)
				}
				return makeProxy([...path, prop])
			},
			apply(_target, _thisArg, args) {
				return makeProxy([...path, args[0]])
			},
		})
	}

	return {
		v1: makeProxy(['v1']),
		calls,
		respond(next) {
			responder = next
		},
		reset() {
			calls.length = 0
			responder = () => OK
		},
	}
}
