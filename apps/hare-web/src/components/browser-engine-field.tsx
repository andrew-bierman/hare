// Which engine runs the agent's browser. Shown under the Browser tool, only while it is on.
import {
	type AgentDefinition,
	BROWSER_ENGINE_HINT,
	BROWSER_ENGINE_LABELS,
	BROWSER_ENGINES,
	type BrowserEngine,
} from '@hare/definition'
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'

export function BrowserEngineField({
	id,
	tools,
	disabled = false,
	onChange,
}: {
	id: string
	tools: AgentDefinition['tools']
	disabled?: boolean
	onChange: (engine: BrowserEngine) => void
}) {
	// Either switch turns the browser off, as in the Browser row above.
	if (!tools.browser || tools.approval.browser === 'off') return null
	return (
		<Field>
			<FieldLabel htmlFor={id}>Browser engine</FieldLabel>
			<Select
				value={tools.browserEngine}
				disabled={disabled}
				onValueChange={(next) => onChange(next as BrowserEngine)}
			>
				<SelectTrigger id={id} className="w-full">
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					{BROWSER_ENGINES.map((engine) => (
						<SelectItem key={engine} value={engine}>
							{BROWSER_ENGINE_LABELS[engine]}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
			<FieldDescription>{BROWSER_ENGINE_HINT}</FieldDescription>
		</Field>
	)
}
