// Which tools the agent may use, summary/bulk approval controls, and whether each asks first.
import { SELF_SETTINGS_HINT, SELF_SETTINGS_LABEL } from '@hare/definition'
import { useId } from 'react'
import { BrowserEngineField } from '@/components/browser-engine-field'
import { SettingsSection } from '@/components/settings-groups'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import { TOOL_GROUPS } from '@/lib/agent-tools'
import { summarizeToolCapabilities, type ToolCapabilitiesSummary } from '@/lib/response-schema-ui'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

/** Presentational summary strip and bulk policy actions for tool capabilities, exported for SSR testing. */
export function ToolsSummaryBar({
	summary,
	disabled,
	onApplyBulk,
}: {
	summary: ToolCapabilitiesSummary
	disabled: boolean
	onApplyBulk: (mode: ToolGroupSetting) => void
}) {
	return (
		<div
			className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2 text-xs"
			data-tools-summary-bar
		>
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="font-medium text-foreground tabular-nums">
					{summary.enabled} / {summary.total} tools enabled
				</span>
				{summary.alwaysCount > 0 && (
					<Badge variant="secondary" className="tabular-nums">
						{summary.alwaysCount} Always
					</Badge>
				)}
				{summary.askCount > 0 && (
					<Badge variant="outline" className="tabular-nums">
						{summary.askCount} Ask
					</Badge>
				)}
				{summary.offCount > 0 && (
					<Badge variant="outline" className="text-muted-foreground tabular-nums">
						{summary.offCount} Off
					</Badge>
				)}
			</div>
			<div
				className="flex flex-wrap items-center gap-1"
				role="group"
				aria-label="Bulk tool approval presets"
			>
				<Button
					type="button"
					size="xs"
					variant="outline"
					disabled={disabled}
					onClick={() => onApplyBulk('ask')}
				>
					All Ask
				</Button>
				<Button
					type="button"
					size="xs"
					variant="outline"
					disabled={disabled}
					onClick={() => onApplyBulk('always')}
				>
					All Always
				</Button>
				<Button
					type="button"
					size="xs"
					variant="ghost"
					disabled={disabled || summary.enabled === 0}
					onClick={() => onApplyBulk('off')}
				>
					All Off
				</Button>
			</div>
		</div>
	)
}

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

	function applyBulk(next: ToolGroupSetting) {
		for (const [name] of TOOL_GROUPS) {
			if (next === 'off') {
				form.setFieldValue(`tools.${name}`, false)
			} else {
				form.setFieldValue(`tools.${name}`, true)
				form.setFieldValue(`tools.approval.${name}`, next)
			}
		}
	}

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
			<form.Subscribe selector={(s) => s.values.tools}>
				{(tools) => (
					<ToolsSummaryBar
						summary={summarizeToolCapabilities(tools)}
						disabled={disabled}
						onApplyBulk={applyBulk}
					/>
				)}
			</form.Subscribe>
			<form.AppField name="tools.toolSearch">
				{(f) => (
					<f.SwitchField
						label="Tool search"
						hint="Find and call tools by description instead of listing them all."
					/>
				)}
			</form.AppField>
			<form.AppField name="tools.selfSettings">
				{(f) => <f.SwitchField label={SELF_SETTINGS_LABEL} hint={SELF_SETTINGS_HINT} />}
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
