// The form that adds or rotates a BYOK key: a Cloudflare AI Gateway by its account and gateway ID, or any other
// provider or gateway by name and base URL. Secrets live only in this form's state and the request body.
import { CLOUDFLARE_DEFAULT_GATEWAY_ID, CLOUDFLARE_GATEWAY_PROVIDER } from '@hare/definition'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
	BYOK_GATEWAY_PRESETS,
	BYOK_PROVIDERS,
	type ByokKeyFormState,
	type ByokKeyProblems,
	cloudflareKeyForm,
	freeProviderName,
	initialByokKeyForm,
} from '@/lib/byok-key-form'

interface FieldsProps {
	form: ByokKeyFormState
	problems: ByokKeyProblems
	disabled: boolean
	rotating: boolean
	savedProviders: readonly string[]
	onChange: (patch: Partial<ByokKeyFormState>) => void
	onSubmit: () => void
}

function TextField({
	label,
	name,
	placeholder,
	secret = false,
	locked = false,
	list,
	children,
	form,
	problems,
	disabled,
	onChange,
	onSubmit,
}: Omit<FieldsProps, 'rotating' | 'savedProviders'> & {
	label: string
	name: keyof ByokKeyProblems
	placeholder?: string
	secret?: boolean
	locked?: boolean
	list?: readonly string[]
	children?: React.ReactNode
}) {
	const id = `${useId()}-${name}`
	const problem = problems[name]
	return (
		<Field data-invalid={!!problem}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Input
				id={id}
				type={secret ? 'password' : 'text'}
				list={list && `${id}-list`}
				value={form[name]}
				placeholder={placeholder}
				autoComplete={secret ? 'new-password' : 'off'}
				spellCheck={false}
				aria-invalid={!!problem}
				disabled={disabled || locked}
				onChange={(e) => onChange({ [name]: e.target.value })}
				onKeyDown={(e) => {
					if (e.key !== 'Enter') return
					e.preventDefault()
					onSubmit()
				}}
			/>
			{list && (
				<datalist id={`${id}-list`}>
					{list.map((option) => (
						<option key={option} value={option} />
					))}
				</datalist>
			)}
			{children}
			{problem && <FieldError>{problem}</FieldError>}
		</Field>
	)
}

function CloudflareFields(props: FieldsProps) {
	const { form, rotating } = props
	const name = form.provider.trim() || CLOUDFLARE_GATEWAY_PROVIDER
	return (
		<>
			<FieldDescription>
				Routes to every provider your gateway supports: OpenAI, Anthropic, Google, Workers AI, Groq
				and more. Hare builds the URL for you. Any model your gateway can run is a custom model you
				can type in an agent’s settings.
			</FieldDescription>
			<TextField {...props} name="accountId" label="Account ID" placeholder="32 letters and digits">
				<FieldDescription>
					In the Cloudflare dashboard, open AI Gateway. The ID is in the page address.
				</FieldDescription>
			</TextField>
			<TextField {...props} name="cloudflareGatewayId" label="Gateway ID" placeholder="my-gateway">
				<FieldDescription>
					The gateway’s name. Every account has one called “{CLOUDFLARE_DEFAULT_GATEWAY_ID}”.
				</FieldDescription>
			</TextField>
			<TextField
				{...props}
				name="gatewayToken"
				label="Gateway token"
				placeholder="Cloudflare API token"
				secret
			>
				<FieldDescription>
					A Cloudflare token with AI Gateway Run permission. It is all you need if your provider
					keys are stored in the gateway or you pay through Cloudflare.
				</FieldDescription>
			</TextField>
			<TextField
				{...props}
				name="apiKey"
				label="Provider key (optional)"
				placeholder="Only if the gateway does not hold it"
				secret
			>
				<FieldDescription>
					Sent to the provider through the gateway, so only that provider’s models will work.
				</FieldDescription>
			</TextField>
			<TextField {...props} name="provider" label="Name in Hare" locked={rotating}>
				<FieldDescription>
					Agents use its models as{' '}
					<code>
						{name}/{'<provider>/<model>'}
					</code>
					.
				</FieldDescription>
			</TextField>
		</>
	)
}

function ProviderFields(props: FieldsProps) {
	const { form, disabled, rotating, savedProviders, onChange } = props
	return (
		<>
			<TextField
				{...props}
				name="provider"
				label="Provider"
				placeholder="anthropic"
				locked={rotating}
				list={BYOK_PROVIDERS}
			>
				<div className="flex flex-wrap gap-1.5">
					{BYOK_PROVIDERS.map((name) => (
						<Button
							key={name}
							type="button"
							variant={form.provider.trim() === name ? 'secondary' : 'outline'}
							size="sm"
							disabled={disabled || rotating}
							onClick={() => onChange({ provider: name })}
						>
							{name}
						</Button>
					))}
				</div>
				<FieldDescription>
					Pick a vendor, or name your own gateway. Agents use its models as {'<provider>/<model>'}.
				</FieldDescription>
			</TextField>
			<TextField
				{...props}
				name="apiKey"
				label="Provider key"
				placeholder="Enter the provider key"
				secret
			/>
			<TextField
				{...props}
				name="baseUrl"
				label="Custom gateway URL (optional)"
				placeholder="https://api.minimax.io/v1"
			>
				<FieldDescription>
					A gateway or proxy of your own, which requests go to with your key. Leave blank for the
					vendor’s standard API. It must be OpenAI-compatible, or have an /anthropic path.
				</FieldDescription>
				<div className="flex flex-wrap items-center gap-1.5" data-byok-gateway-presets>
					<span className="text-muted-foreground text-xs">Custom gateway presets:</span>
					{BYOK_GATEWAY_PRESETS.map((preset) => (
						<Button
							key={preset.provider}
							type="button"
							variant={form.baseUrl.trim() === preset.baseUrl ? 'secondary' : 'outline'}
							size="sm"
							disabled={disabled}
							onClick={() =>
								onChange({
									baseUrl: preset.baseUrl,
									...(!rotating && {
										provider: freeProviderName(preset.provider, savedProviders),
									}),
								})
							}
						>
							{preset.label}
						</Button>
					))}
				</div>
			</TextField>
			<TextField
				{...props}
				name="gatewayId"
				label="Hare-hosted AI Gateway ID (optional)"
				placeholder="my-gateway"
			>
				<FieldDescription>
					Only for a gateway on this Hare deployment’s own Cloudflare account. A base URL takes
					precedence.
				</FieldDescription>
			</TextField>
		</>
	)
}

export function ByokKeyFields(props: FieldsProps) {
	const { form, disabled, rotating, savedProviders, onChange } = props
	return (
		<FieldGroup className="gap-3">
			{rotating ? (
				<FieldDescription role="status">
					Enter a new key for {form.provider} and choose Rotate key to replace the current one.
					{form.kind === 'cloudflare' &&
						' This replaces both the gateway token and the provider key.'}
				</FieldDescription>
			) : (
				<Field>
					<FieldLabel>What do you want to add?</FieldLabel>
					<ToggleGroup
						type="single"
						variant="outline"
						className="flex-wrap"
						aria-label="What do you want to add?"
						value={form.kind}
						disabled={disabled}
						onValueChange={(kind) => {
							if (kind === 'cloudflare') onChange(cloudflareKeyForm(savedProviders))
							else if (kind === 'provider') onChange(initialByokKeyForm())
						}}
					>
						<ToggleGroupItem value="cloudflare">Cloudflare AI Gateway</ToggleGroupItem>
						<ToggleGroupItem value="provider">Provider key or custom gateway</ToggleGroupItem>
					</ToggleGroup>
					<FieldDescription>
						This adds a connection: where requests go and whose key pays. It does not choose a
						model. You pick or type models, including custom ones, in an agent’s settings.
					</FieldDescription>
				</Field>
			)}
			{form.kind === 'cloudflare' ? <CloudflareFields {...props} /> : <ProviderFields {...props} />}
		</FieldGroup>
	)
}
