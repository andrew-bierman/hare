// Scheduled tasks: the switch and limits saved with the agent, around the live list of tasks.
import type { AgentSettings as Settings } from '@hare/core'
import type { AgentDefinition } from '@hare/definition'
import { SchedulesSection } from '@/components/schedules-section'
import { SettingsSection } from '@/components/settings-groups'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export function SchedulesSettings({
	form,
	disabled,
	agent,
	definition,
	userId,
	canEdit,
	advancedGroup,
}: {
	form: SettingsForm
	disabled: boolean
	agent: Settings['agent']
	definition: AgentDefinition
	userId: string
	canEdit: boolean
	advancedGroup: RenderAdvancedGroup
}) {
	return (
		<SettingsSection
			title="Scheduled tasks"
			description="Recurring prompts that run as metered turns in the agent's timezone. Only the organization owner can add, edit, or remove them."
			disabled={disabled}
			footer={
				<>
					<SchedulesSection
						agentId={agent.id}
						userId={userId}
						enabled={definition.schedules.enabled}
						canEdit={canEdit}
						maxPerAgent={definition.schedules.maxPerAgent}
						minIntervalMinutes={definition.schedules.minIntervalMinutes}
						defaultTimezone={definition.timezone}
						workflows={definition.workflows.map((workflow) => workflow.name)}
					/>
					{advancedGroup({
						group: 'schedules',
						children: (
							<>
								<form.AppField name="schedules.maxPerAgent">
									{(f) => (
										<f.NumberField
											label="Max schedules per agent"
											hint="Maximum number of scheduled tasks on this agent (1–50)."
										/>
									)}
								</form.AppField>
								<form.AppField name="schedules.minIntervalMinutes">
									{(f) => (
										<f.NumberField
											label="Minimum interval (minutes)"
											hint="Shortest gap allowed between scheduled runs (1–60)."
										/>
									)}
								</form.AppField>
							</>
						),
					})}
				</>
			}
		>
			<form.AppField name="schedules.enabled">
				{(f) => (
					<f.SwitchField label="Scheduled tasks" hint="Off keeps saved tasks but runs none." />
				)}
			</form.AppField>
		</SettingsSection>
	)
}
