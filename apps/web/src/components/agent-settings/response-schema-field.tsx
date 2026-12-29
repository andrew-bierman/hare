import { responseSchemaProblem, supportsStructuredOutput } from '@hare/kit/browser'
import { TriangleAlertIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'

export function ResponseSchemaField({
	value,
	onChange,
	modelId,
	fallbackId,
	disabled,
}: {
	value: Record<string, unknown> | null
	onChange: (next: Record<string, unknown> | null) => void
	modelId: string
	fallbackId: string
	disabled: boolean
}) {
	const id = useId()
	const [draft, setDraft] = useState<string>(() => (value ? JSON.stringify(value, null, 2) : ''))
	const [error, setError] = useState<string | null>(null)
	const unsupportedModel =
		value !== null
			? !supportsStructuredOutput(modelId)
				? modelId
				: !supportsStructuredOutput(fallbackId)
					? fallbackId
					: null
			: null

	function handleChange(text: string) {
		setDraft(text)
		const trimmed = text.trim()
		if (trimmed === '') {
			setError(null)
			onChange(null)
			return
		}
		let parsed: unknown
		try {
			parsed = JSON.parse(trimmed)
		} catch (e) {
			setError(`Invalid JSON: ${e instanceof Error ? e.message : String(e)}`)
			return
		}
		const problem = responseSchemaProblem(parsed)
		if (problem) {
			setError(problem)
			return
		}
		setError(null)
		onChange(parsed as Record<string, unknown>)
	}

	return (
		<Field>
			<FieldLabel htmlFor={id}>Response schema (JSON Schema)</FieldLabel>
			<Textarea
				id={id}
				value={draft}
				onChange={(e) => handleChange(e.target.value)}
				disabled={disabled}
				rows={6}
				className="font-mono md:text-xs"
				placeholder='{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"],"additionalProperties":false}'
			/>
			<FieldDescription>
				Draft 2020-12 or draft-07, root object or array, up to 16 KiB. Leave empty to turn it off.
			</FieldDescription>
			<FieldDescription className="font-medium text-foreground/80">
				{value === null
					? 'Effective: Off (all turns return plain text).'
					: 'Effective: On for scheduled, webhook event, API, and sub-agent turns · Chat and voice stay plain text.'}
			</FieldDescription>
			{error && <FieldError>{error}</FieldError>}
			{unsupportedModel && (
				<Alert>
					<TriangleAlertIcon />
					<AlertDescription>
						{unsupportedModel} does not support structured output. Choose a different model before
						saving.
					</AlertDescription>
				</Alert>
			)}
		</Field>
	)
}
