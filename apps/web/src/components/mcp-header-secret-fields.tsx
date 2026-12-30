// Input fields and preset/visibility controls for a server's static HTTP header secret.
import { EyeIcon, EyeOffIcon, InfoIcon } from 'lucide-react'
import { useState } from 'react'
import { ConfirmButton } from '@/components/confirm-button'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import type { McpHeaderSecretProblems } from '@/lib/mcp-header-secrets'
import { authorizationSchemeHint, MCP_HEADER_NAME_PRESETS } from '@/lib/mcp-secret-ux'

export function McpHeaderSecretFields({
	id,
	serverName,
	headerName,
	secret,
	configured,
	shownHeaderName,
	locked,
	saving,
	clearing,
	visibleProblems,
	onHeaderNameChange,
	onSecretChange,
	onSubmit,
	onClear,
	submitOnEnter,
}: {
	id: string
	serverName: string
	headerName: string
	secret: string
	configured: boolean
	shownHeaderName: string | null | undefined
	locked: boolean
	saving: boolean
	clearing: boolean
	visibleProblems: McpHeaderSecretProblems
	onHeaderNameChange?: (next: string) => void
	onSecretChange?: (next: string) => void
	onSubmit?: () => void
	onClear?: () => void
	submitOnEnter: (e: React.KeyboardEvent) => void
}) {
	const [revealed, setRevealed] = useState(false)
	const showPlaintext = revealed && secret.length > 0 && !locked
	const schemeHint = !visibleProblems.secret ? authorizationSchemeHint(headerName, secret) : null
	const activePreset = headerName.trim().toLowerCase()

	const handleSubmit = () => {
		setRevealed(false)
		onSubmit?.()
	}

	const handleClear = () => {
		setRevealed(false)
		onClear?.()
	}

	return (
		<FieldGroup className="gap-3">
			<Field data-invalid={!!visibleProblems.headerName}>
				<FieldLabel htmlFor={`${id}-header-name`}>Header name</FieldLabel>
				<Input
					id={`${id}-header-name`}
					name={`mcp-header-secret-name-${serverName}`}
					value={headerName}
					placeholder="Authorization"
					autoComplete="off"
					autoCapitalize="none"
					spellCheck={false}
					disabled={locked}
					aria-invalid={!!visibleProblems.headerName}
					onChange={(e) => onHeaderNameChange?.(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter') setRevealed(false)
						submitOnEnter(e)
					}}
				/>
				<div
					className="flex flex-wrap items-center gap-1.5"
					role="group"
					aria-label="Common HTTP header presets"
				>
					{MCP_HEADER_NAME_PRESETS.map((preset) => {
						const selected = activePreset === preset.name.toLowerCase()
						return (
							<Button
								key={preset.name}
								type="button"
								size="xs"
								variant={selected ? 'secondary' : 'outline'}
								className="h-6 font-mono text-[11px]"
								disabled={locked}
								aria-pressed={selected}
								title={preset.description}
								onClick={() => onHeaderNameChange?.(preset.name)}
							>
								{preset.name}
							</Button>
						)
					})}
				</div>
				<FieldDescription>
					HTTP header the secret is sent in, for example Authorization or X-Api-Key.
				</FieldDescription>
				{visibleProblems.headerName && <FieldError>{visibleProblems.headerName}</FieldError>}
			</Field>
			<Field data-invalid={!!visibleProblems.secret}>
				<FieldLabel htmlFor={`${id}-secret`}>Header secret</FieldLabel>
				<div className="flex items-center gap-1.5">
					<Input
						id={`${id}-secret`}
						name={`mcp-header-secret-value-${serverName}`}
						type={showPlaintext ? 'text' : 'password'}
						value={secret}
						placeholder={configured ? 'Enter a new secret to replace it' : 'Enter the secret value'}
						autoComplete="new-password"
						spellCheck={false}
						disabled={locked}
						aria-invalid={!!visibleProblems.secret}
						onChange={(e) => {
							if (!e.target.value) setRevealed(false)
							onSecretChange?.(e.target.value)
						}}
						onKeyDown={(e) => {
							if (e.key === 'Enter') setRevealed(false)
							submitOnEnter(e)
						}}
					/>
					<Button
						type="button"
						size="icon"
						variant="outline"
						className="size-9 shrink-0"
						disabled={locked || secret.length === 0}
						aria-label={showPlaintext ? 'Hide secret' : 'Show secret'}
						aria-pressed={showPlaintext}
						onClick={() => setRevealed((prev) => !prev)}
					>
						{showPlaintext ? <EyeOffIcon className="size-4" /> : <EyeIcon className="size-4" />}
					</Button>
				</div>
				{schemeHint && (
					<p
						className="flex items-center gap-1.5 text-muted-foreground text-xs"
						data-mcp-header-auth-hint
					>
						<InfoIcon className="size-3.5 shrink-0" />
						<span>{schemeHint}</span>
					</p>
				)}
				<FieldDescription>
					Masked, cleared after submit, and never stored in the agent definition.
				</FieldDescription>
				{visibleProblems.secret && <FieldError>{visibleProblems.secret}</FieldError>}
			</Field>
			<Field orientation="horizontal" className="flex-wrap">
				<Button type="button" disabled={locked} aria-busy={saving} onClick={handleSubmit}>
					{saving && <Spinner />}
					{configured ? 'Update secret' : 'Set secret'}
				</Button>
				{configured && (
					<ConfirmButton
						label="Clear secret"
						title={`Clear the secret for ${serverName}?`}
						description={`Requests to this server will no longer send ${shownHeaderName ?? 'the header'}. The stored value cannot be recovered.`}
						pending={clearing}
						disabled={locked}
						onConfirm={handleClear}
					/>
				)}
			</Field>
		</FieldGroup>
	)
}
