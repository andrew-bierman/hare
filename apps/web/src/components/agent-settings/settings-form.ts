// The one form behind every settings section, and what the sections share.
import type { AgentDefinition } from '@hare/definition'
import type { ReactNode } from 'react'
import { useAppForm } from '@/components/settings-fields'
import { type AdvancedGroupId, problemNames } from '@/lib/settings-groups'
import { validateAgentDefinition } from '@/lib/agent-settings-validation'

export function useSettingsForm(options: {
	definition: AgentDefinition
	save: (value: AgentDefinition) => Promise<unknown>
	/** Shows where the first problem is; gets the names of the fields that failed. */
	onInvalid: (problems: string[]) => void
	onDirtyChange?: (dirty: boolean) => void
}) {
	return useAppForm({
		defaultValues: options.definition,
		validators: { onChange: validateAgentDefinition },
		listeners: options.onDirtyChange
			? {
					onChange: ({ formApi }) => options.onDirtyChange?.(!formApi.state.isDefaultValue),
				}
			: undefined,
		// Save stays enabled so pressing it can show where the problem is.
		canSubmitWhenInvalid: true,
		onSubmitInvalid: ({ formApi }) => options.onInvalid(problemNames(formApi.state.fieldMeta)),
		onSubmit: async ({ value, formApi }) => {
			await options.save(value)
			formApi.reset(value)
		},
	})
}

export type SettingsForm = ReturnType<typeof useSettingsForm>

/** Renders a collapsible group whose open state the form keeps, so a failed save can open it. */
export type RenderAdvancedGroup = (options: {
	group: AdvancedGroupId
	children: ReactNode
}) => ReactNode
