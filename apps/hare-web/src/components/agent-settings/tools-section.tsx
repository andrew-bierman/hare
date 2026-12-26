// Which tools the agent may use, and whether each asks first.
import type { ToolApprovalGroup } from '@hare/definition'
import { useId } from 'react'
import { BrowserEngineField } from '@/components/browser-engine-field'
import { SettingsSection } from '@/components/settings-groups'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export function ToolsSection({
	form,
	disabled,
	compact,
	advancedGroup,
}: {
	form: SettingsForm
	disabled: boolean
	compact: boolean
	advancedGroup: RenderAdvancedGroup
}) {
	const toolsId = useId()
	return (
		<SettingsSection
			title="Tools"
			description="What the agent may use, and whether it asks first."
			disabled={disabled}
			footer={
				!compact &&
				advancedGroup({
					group: 'tools',
					children: (
						<form.AppField name="tools.maxResultChars">
							{(f) => (
								<f.NumberField
									label="Tool result cap (characters)"
									hint="Longer results are cut before the model reads them."
								/>
							)}
						</form.AppField>
					),
				})
			}
		>
			<form.AppField name="tools.toolSearch">
				{(f) => (
					<f.SwitchField
						label="Tool search"
						hint="Find and call tools by description instead of listing them all."
					/>
				)}
			</form.AppField>
			{TOOL_GROUPS.map(([name, label, hint]) => (
				<form.Subscribe
					key={name}
					selector={(s) => ({
						enabled: s.values.tools[name],
						mode: s.values.tools.approval[name],
					})}
				>
					{({ enabled, mode }) => {
						const value: ToolGroupSetting = enabled ? mode : 'off'
						const fieldId = `${toolsId}-${name}`
						return (
							<Field>
								<FieldLabel htmlFor={fieldId}>{label}</FieldLabel>
								<Select
									value={value}
									onValueChange={(next) => {
										if (next === 'off') {
											form.setFieldValue(`tools.${name}`, false)
										} else {
											form.setFieldValue(`tools.${name}`, true)
											form.setFieldValue(`tools.approval.${name}`, next as 'always' | 'ask')
										}
									}}
								>
									<SelectTrigger id={fieldId} className="w-full">
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										<SelectItem value="off">Off</SelectItem>
										<SelectItem value="ask">Ask</SelectItem>
										<SelectItem value="always">Always</SelectItem>
									</SelectContent>
								</Select>
								<FieldDescription>
									{hint} {TOOL_GROUP_EFFECT[value]}.
								</FieldDescription>
							</Field>
						)
					}}
				</form.Subscribe>
			))}
			{/* Browser is the last tool group, so its engine sits right under it. */}
			<form.Subscribe selector={(s) => s.values.tools}>
				{(tools) => (
					<BrowserEngineField
						id={`${toolsId}-browserEngine`}
						tools={tools}
						disabled={disabled}
						onChange={(next) => form.setFieldValue('tools.browserEngine', next)}
					/>
				)}
			</form.Subscribe>
		</SettingsSection>
	)
}

type ToolGroupSetting = 'off' | 'ask' | 'always'

const TOOL_GROUP_EFFECT: Record<ToolGroupSetting, string> = {
	off: 'Off: hidden from the model',
	ask: 'Ask: waits for approval before running',
	always: 'Always: runs without asking',
}

/** The switchable tool groups in display order. */
export const TOOL_GROUPS: ReadonlyArray<readonly [ToolApprovalGroup, string, string]> = [
	['webSearch', 'Web search', 'Search the web. Each search is charged.'],
	['webFetch', 'Web fetch', 'Read a web page.'],
	['reminders', 'Reminders', 'Schedule a message for later.'],
	['historySearch', 'History search', 'Search this thread, including compacted messages.'],
	['workspace', 'Workspace', 'Read and write files in a per-thread workspace.'],
	[
		'codeExecution',
		'Code execution',
		'Run code the model writes in a sandbox with no network. The code can call the other tools here and MCP tools, but not Workspace, Browser, or sub-agents; tools set to Ask still wait for approval.',
	],
	['browser', 'Browser', 'Drive a real browser: open pages, click, type, and read what loads.'],
]
