// An agent's settings, rendered from the server-built spec (packages/definition/src/settings-spec.ts). The
// spec decides the pages, the sections and the control for every field, so the web app and the SwiftUI app
// show the same form. This file only fetches the spec, saves a new version, and renders the live data panels
// the spec asks for.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useRouteContext } from '@tanstack/react-router'
import { TriangleAlertIcon } from 'lucide-react'
import { useMemo } from 'react'
import { toast } from 'sonner'
import { AgentMemory } from '@/components/agent-memory'
import { AgentWebhooks } from '@/components/agent-webhooks'
import { SchedulesSection } from '@/components/schedules-section'
import { SettingsSpecForm } from '@/components/settings-spec-form'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Skeleton } from '@/components/ui/skeleton'
import { agentSettingsSpecQuery, saveAgentRequest } from '@/lib/agent-settings'

export function AgentSettingsForm({
	settings,
	userId,
	mode = 'full',
}: {
	settings: Settings
	userId: string
	mode?: 'full' | 'compact'
}) {
	const { agent, canEdit, definition } = settings
	const { session } = useRouteContext({ from: '/_app' })
	const orgId = session.session.activeOrganizationId ?? ''
	const queryClient = useQueryClient()
	const spec = useQuery(agentSettingsSpecQuery(orgId, agent.id))
	const save = useMutation({
		mutationFn: (next: AgentDefinition) => saveAgentRequest(orgId, agent.id, next),
		onSuccess: async ({ versionNumber }) => {
			toast.success(`Saved version ${versionNumber}`)
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: ['agents'] }),
				queryClient.invalidateQueries({ queryKey: ['agents', orgId, agent.id, 'settings'] }),
				queryClient.invalidateQueries({ queryKey: ['agents', orgId, agent.id, 'settings-spec'] }),
			])
		},
	})

	const panels = useMemo(
		() => ({
			memory: (
				<AgentMemory agentId={agent.id} userId={userId} enabled={definition.memory.enabled} />
			),
			schedules: (
				<SchedulesSection
					agentId={agent.id}
					userId={userId}
					enabled={definition.schedules.enabled}
					canEdit={canEdit}
					maxPerAgent={definition.schedules.maxPerAgent}
					minIntervalMinutes={definition.schedules.minIntervalMinutes}
					defaultTimezone={definition.timezone}
				/>
			),
			webhooks: <AgentWebhooks orgId={orgId} agentId={agent.id} canEdit={canEdit} />,
		}),
		[agent.id, canEdit, definition, orgId, userId],
	)

	if (spec.isPending) return <Skeleton className="h-96 w-full" />
	if (spec.isError) {
		return (
			<Alert variant="destructive">
				<TriangleAlertIcon />
				<AlertDescription>
					Could not load settings:{' '}
					{spec.error instanceof Error ? spec.error.message : String(spec.error)}
				</AlertDescription>
			</Alert>
		)
	}
	return (
		<SettingsSpecForm
			key={agent.versionNumber ?? 'draft'}
			spec={spec.data.spec}
			agentId={agent.id}
			userId={userId}
			canEdit={canEdit}
			mode={mode}
			saving={save.isPending}
			saveError={save.error?.message ?? null}
			onSave={async (next) => {
				await save.mutateAsync(next)
			}}
			panels={panels}
		/>
	)
}
