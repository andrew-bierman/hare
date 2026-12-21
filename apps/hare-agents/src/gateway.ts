/** Returns the trimmed AI Gateway id, or undefined when unset/blank. */
export function resolveGatewayId(env: { AI_GATEWAY_ID?: string }): string | undefined {
	return env.AI_GATEWAY_ID?.trim() || undefined
}

/** Builds the `createAI` options object, omitting `gateway` when `AI_GATEWAY_ID` is unset. */
export function buildAIOptions<TMetadata>(input: {
	binding: Ai
	env: { AI_GATEWAY_ID?: string }
	requestTimeoutMs: number
	metadata: TMetadata
}) {
	const gatewayId = resolveGatewayId(input.env)
	return {
		binding: input.binding,
		...(gatewayId && {
			gateway: {
				id: gatewayId,
				requestTimeoutMs: input.requestTimeoutMs,
				metadata: input.metadata,
			},
		}),
	}
}
