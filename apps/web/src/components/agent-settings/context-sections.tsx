// What the agent keeps in view: memory about each member, and named context blocks.
import type { AgentSettings as Settings } from '@hare/core'
import {
	overflowWarningForField,
	recommendationHint,
	recommendModelSettings,
} from '@hare/definition'
import { PlusIcon, Trash2Icon } from 'lucide-react'
import { SettingsSection } from '@/components/settings-groups'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldDescription, FieldGroup } from '@/components/ui/field'
import {
	CONTEXT_BLOCK_LABEL_HINT,
	contextBlocksEffectiveLabel,
	MAX_CONTEXT_BLOCKS,
	nextContextBlock,
} from '@/lib/context-blocks'
import { useListKeys } from '@/lib/list-keys'
import type { RenderAdvancedGroup, SettingsForm } from './settings-form'

export function MemorySection({
	form,
	disabled,
	advancedGroup,
	chatModels = [],
}: {
	form: SettingsForm
	disabled: boolean
	advancedGroup: RenderAdvancedGroup
	chatModels?: Settings['options']['chat']
}) {
	return (
		<SettingsSection
			title="Memory"
			description="Durable facts the agent keeps about each member across conversations."
			disabled={disabled}
			footer={advancedGroup({
				group: 'memory',
				children: (
					<form.Subscribe
						selector={(s) => ({
							modelId: s.values.model.id,
							maxTokens: s.values.memory.maxTokens,
						})}
					>
						{({ modelId, maxTokens }) => {
							const chatModel = chatModels.find((m) => m.id === modelId)
							const rec = recommendModelSettings(chatModel)
							const memRec = rec.memory.maxTokens
							const warning = overflowWarningForField({
								path: 'memory.maxTokens',
								value: maxTokens,
								model: chatModel,
								recommendations: rec,
							})
							return (
								<form.AppField name="memory.maxTokens">
									{(f) => (
										<f.NumberField
											label="Memory size (tokens)"
											min={memRec.min}
											max={memRec.max}
											step={100}
											hint={recommendationHint(memRec, { unit: 'tokens' })}
											warning={warning}
										/>
									)}
								</form.AppField>
							)
						}}
					</form.Subscribe>
				),
			})}
		>
			<form.AppField name="memory.enabled">{(f) => <f.SwitchField label="Memory" />}</form.AppField>
		</SettingsSection>
	)
}

export function BlocksSection({
	form,
	disabled,
	compact,
}: {
	form: SettingsForm
	disabled: boolean
	compact: boolean
}) {
	const rowKeys = useListKeys(form.state.values.blocks.length)
	return (
		<SettingsSection
			title="Context blocks"
			description={`Named notes the agent always sees. Up to ${MAX_CONTEXT_BLOCKS}.`}
			disabled={disabled}
			footer={
				<form.Subscribe selector={(s) => s.values.blocks}>
					{(blocks) => (
						<FieldDescription className="font-medium text-foreground/80">
							{contextBlocksEffectiveLabel(blocks)}
						</FieldDescription>
					)}
				</form.Subscribe>
			}
		>
			<form.Field name="blocks" mode="array">
				{(field) => (
					<FieldGroup>
						{field.state.value.map((block, i) => (
							<Card key={rowKeys.keyAt(i)} size="sm">
								<CardHeader>
									<CardTitle>Block {i + 1}</CardTitle>
									<CardAction>
										<Button
											type="button"
											variant="ghost"
											size="icon"
											disabled={disabled}
											aria-label={`Remove block ${block.label || i + 1}`}
											onClick={() => {
												rowKeys.removeAt(i)
												field.removeValue(i)
											}}
										>
											<Trash2Icon />
										</Button>
									</CardAction>
								</CardHeader>
								<CardContent>
									<FieldGroup>
										<form.AppField name={`blocks[${i}].label`}>
											{(f) => <f.TextField label="Label" hint={CONTEXT_BLOCK_LABEL_HINT} />}
										</form.AppField>
										<form.AppField name={`blocks[${i}].description`}>
											{(f) => (
												<f.TextField
													label="Description"
													hint="Tells the model what this block holds (max 200 characters)."
												/>
											)}
										</form.AppField>
										<form.AppField name={`blocks[${i}].maxTokens`}>
											{(f) => (
												<f.NumberField
													label="Max tokens"
													step={100}
													hint="Per-block token cap (100–8,000; default 1,000)."
												/>
											)}
										</form.AppField>
										<form.AppField name={`blocks[${i}].writable`}>
											{(f) => (
												<f.SwitchField
													label="Writable"
													hint="On: the agent updates this block during the conversation. Off: read-only, always the initial content."
												/>
											)}
										</form.AppField>
										<form.AppField name={`blocks[${i}].initial`}>
											{(f) => (
												<f.TextField
													label="Initial content"
													hint="Starts as this text; read-only blocks always contain it."
													multiline
													rows={compact ? 3 : 4}
												/>
											)}
										</form.AppField>
									</FieldGroup>
								</CardContent>
							</Card>
						))}
						<Field orientation="horizontal">
							<Button
								type="button"
								variant="outline"
								disabled={disabled || field.state.value.length >= MAX_CONTEXT_BLOCKS}
								onClick={() => {
									rowKeys.append()
									field.pushValue(nextContextBlock(field.state.value))
								}}
							>
								<PlusIcon />
								Add block
							</Button>
						</Field>
					</FieldGroup>
				)}
			</form.Field>
		</SettingsSection>
	)
}
