import { queryOptions } from '@tanstack/react-query'
import { apiClient, unwrap } from './api-client'

export const exportAgentQuery = (orgId: string, agentId: string) =>
	queryOptions({
		queryKey: ['agents', orgId, agentId, 'export'] as const,
		queryFn: async () =>
			unwrap(await (await apiClient()).v1.orgs({ orgId }).agents({ agentId }).export.get()),
		enabled: Boolean(orgId && agentId),
	})

export async function previewImportRequest(orgId: string, definition: unknown) {
	return unwrap(
		await (await apiClient()).v1.orgs({ orgId }).agents.import.preview.post({ definition }),
	)
}

export async function importAgentRequest(orgId: string, definition: unknown) {
	return unwrap(await (await apiClient()).v1.orgs({ orgId }).agents.import.post({ definition }))
}

export async function loadImportPreview<TPreview>(options: {
	readText: () => Promise<string>
	requestPreview: (definition: unknown) => Promise<TPreview>
	isCurrent: () => boolean
}): Promise<
	{ ok: true; parsed: unknown; preview: TPreview } | { ok: false; message: string } | null
> {
	let json: unknown
	try {
		const text = await options.readText()
		if (!options.isCurrent()) return null
		json = JSON.parse(text)
	} catch {
		return options.isCurrent() ? { ok: false, message: 'That file is not valid JSON.' } : null
	}
	try {
		const preview = await options.requestPreview(json)
		if (!options.isCurrent()) return null
		return { ok: true, parsed: json, preview }
	} catch (error) {
		if (!options.isCurrent()) return null
		return {
			ok: false,
			message: error instanceof Error ? error.message : 'Could not preview import.',
		}
	}
}
