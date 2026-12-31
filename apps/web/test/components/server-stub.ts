// Stands in for the server half of isomorphic code, which a component test never runs.

/** Without the Start compiler an isomorphic function has no client half, so pick it here. */
export function createIsomorphicFn() {
	const half = (client?: unknown) => {
		const run = (...args: unknown[]) => (client as (...rest: unknown[]) => unknown)(...args)
		return Object.assign(run, {
			client: (implementation: unknown) => half(implementation),
			server: () => half(client),
		})
	}
	return half()
}

export function getRequestHeaders() {
	return new Headers()
}

export function getApi(): never {
	throw new Error('The API only runs on the server.')
}

export function getAuth(): never {
	throw new Error('Auth only runs on the server.')
}

export function getCookie(): undefined {
	return undefined
}
