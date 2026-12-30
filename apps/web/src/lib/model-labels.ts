// Friendly model names from the live catalog, shared by every screen that names a model.
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { newAgentOptionsQuery } from '@/lib/agent-queries'

export interface ModelLabelOption {
	id: string
	label: string
}

export type ModelLabelMap = ReadonlyMap<string, string>

const EMPTY_LABELS: ModelLabelMap = new Map()

/** Catalog labels by model id. */
export function buildModelLabelMap(models: readonly ModelLabelOption[] | undefined): ModelLabelMap {
	if (!models || models.length === 0) return EMPTY_LABELS
	return new Map(models.map((model) => [model.id, model.label]))
}

/**
 * The catalog's name for a model. A model the catalog does not list (one on the organization's own
 * key) keeps its whole id, because its provider prefix is what tells two same-named models apart.
 */
export function modelLabel(labels: ModelLabelMap, id: string | null | undefined): string {
	if (!id) return 'No model'
	return labels.get(id) ?? id
}

/** Live catalog labels for the organization. Empty until the catalog loads, so ids show meanwhile. */
export function useModelLabels(orgId: string): ModelLabelMap {
	const options = useQuery(newAgentOptionsQuery(orgId))
	return useMemo(() => buildModelLabelMap(options.data?.models), [options.data?.models])
}
