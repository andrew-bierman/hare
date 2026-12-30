import { responseSchemaProblem, supportsStructuredOutput } from '@hare/kit/browser'
import {
	CheckIcon,
	CodeIcon,
	CopyIcon,
	EyeIcon,
	SparklesIcon,
	TriangleAlertIcon,
	WandSparklesIcon,
	XIcon,
} from 'lucide-react'
import { useId, useMemo, useState } from 'react'
import { ArtifactPreview } from '@/components/artifact-preview'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Textarea } from '@/components/ui/textarea'
import {
	formatSchemaBytes,
	inspectResponseSchema,
	MAX_RESPONSE_SCHEMA_BYTES,
	RESPONSE_SCHEMA_PRESETS,
} from '@/lib/response-schema-ui'
import { useCopyFeedback } from '@/lib/use-copy-feedback'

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
	const [mode, setMode] = useState<'edit' | 'preview'>('edit')
	const { copied, copy } = useCopyFeedback()

	const stats = useMemo(() => inspectResponseSchema(draft, value), [draft, value])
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

	function applyPreset(schema: Record<string, unknown>) {
		const formatted = JSON.stringify(schema, null, 2)
		setDraft(formatted)
		setError(null)
		onChange(schema)
	}

	function formatDraft() {
		if (!value) return
		setDraft(JSON.stringify(value, null, 2))
	}

	return (
		<Field data-response-schema-field>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<FieldLabel htmlFor={id}>Response schema (JSON Schema)</FieldLabel>
				<div className="flex flex-wrap items-center gap-1.5">
					{stats.bytes > 0 && (
						<Badge
							variant={stats.overLimit ? 'destructive' : 'secondary'}
							className="text-[10px] tabular-nums"
						>
							{formatSchemaBytes(stats.bytes)} / {formatSchemaBytes(MAX_RESPONSE_SCHEMA_BYTES)}
						</Badge>
					)}
					{stats.propertyCount !== null && (
						<Badge variant="outline" className="text-[10px] tabular-nums">
							{stats.propertyCount} {stats.propertyCount === 1 ? 'field' : 'fields'}
							{stats.requiredCount ? ` · ${stats.requiredCount} required` : ''}
						</Badge>
					)}
					{value && (
						<div
							className="inline-flex rounded-md border bg-background p-0.5"
							role="group"
							aria-label="Response schema view mode"
						>
							<button
								type="button"
								aria-pressed={mode === 'edit'}
								onClick={() => setMode('edit')}
								className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium ${
									mode === 'edit'
										? 'bg-secondary text-secondary-foreground'
										: 'text-muted-foreground hover:text-foreground'
								}`}
							>
								<CodeIcon className="size-3" />
								Edit
							</button>
							<button
								type="button"
								aria-pressed={mode === 'preview'}
								onClick={() => setMode('preview')}
								className={`inline-flex items-center gap-1 rounded-xs px-2 py-0.5 text-[11px] font-medium ${
									mode === 'preview'
										? 'bg-secondary text-secondary-foreground'
										: 'text-muted-foreground hover:text-foreground'
								}`}
							>
								<EyeIcon className="size-3" />
								Preview
							</button>
						</div>
					)}
				</div>
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2">
				<div
					className="flex flex-wrap items-center gap-1.5"
					role="group"
					aria-label="Starter JSON schemas"
				>
					<span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
						<SparklesIcon className="size-3" />
						Starters:
					</span>
					{RESPONSE_SCHEMA_PRESETS.map((preset) => (
						<Button
							key={preset.id}
							type="button"
							size="xs"
							variant="outline"
							disabled={disabled}
							title={preset.description}
							onClick={() => applyPreset(preset.schema)}
						>
							{preset.label}
						</Button>
					))}
				</div>
				{draft.trim().length > 0 && (
					<div className="flex flex-wrap items-center gap-1">
						{value && (
							<>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									disabled={disabled}
									onClick={formatDraft}
								>
									<WandSparklesIcon className="mr-1 size-3" />
									Format
								</Button>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() =>
										void copy(JSON.stringify(value, null, 2), {
											errorMessage: 'Could not copy schema.',
										})
									}
								>
									{copied ? (
										<CheckIcon className="mr-1 size-3" />
									) : (
										<CopyIcon className="mr-1 size-3" />
									)}
									{copied ? 'Copied' : 'Copy'}
								</Button>
							</>
						)}
						<Button
							type="button"
							size="xs"
							variant="ghost"
							disabled={disabled}
							onClick={() => {
								setMode('edit')
								handleChange('')
							}}
						>
							<XIcon className="mr-1 size-3" />
							Clear
						</Button>
					</div>
				)}
			</div>

			{mode === 'preview' && value ? (
				<div className="overflow-hidden rounded-md border bg-muted/40">
					<ArtifactPreview
						content={JSON.stringify(value, null, 2)}
						contentType="json"
						filename="response-schema.json"
						className="max-h-72"
					/>
				</div>
			) : (
				<Textarea
					id={id}
					value={draft}
					onChange={(e) => handleChange(e.target.value)}
					disabled={disabled}
					rows={6}
					className="font-mono md:text-xs"
					placeholder='{"type":"object","properties":{"summary":{"type":"string"}},"required":["summary"],"additionalProperties":false}'
				/>
			)}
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
