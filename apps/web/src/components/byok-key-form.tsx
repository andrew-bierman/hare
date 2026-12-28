// The form that adds or rotates a BYOK key: a Cloudflare AI Gateway by its account and gateway ID, or any other
// provider or gateway by name and base URL. Secrets live only in this form's state and the request body.
import {
	byokProviderNameProblem,
	CLOUDFLARE_DEFAULT_GATEWAY_ID,
	CLOUDFLARE_GATEWAY_PROVIDER,
	cloudflareAccountIdProblem,
	cloudflareGatewayBaseUrl,
	cloudflareGatewayIdProblem,
	isByokVendor,
	parseCloudflareGatewayUrl,
} from '@hare/definition'
import { useId } from 'react'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import type { ByokKeyRequest, OrgProviderKeyMetadata } from '@/lib/byok'

export const BYOK_PROVIDERS = ['google', 'minimax', 'anthropic', 'openai'] as const

/**
 * Other gateways the customer runs or pays for themselves: a provider name of their choosing plus the base
 * URL requests go to. `<…>` parts are placeholders the form refuses until they are filled in.
 */
export const BYOK_GATEWAY_PRESETS = [
	{ label: 'OpenRouter', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' },
	{ label: 'LiteLLM', provider: 'litellm', baseUrl: 'https://<your-litellm-host>/v1' },
] as const

/**
 * `base`, or `base-2`, `base-3`… when that name is taken: each saved provider has its own name, so a
 * second gateway of the same kind is added beside the first instead of replacing its key.
 */
export function freeProviderName(base: string, existing: readonly string[]): string {
	const taken = new Set(existing)
	if (!taken.has(base)) return base
	for (let n = 2; ; n++) {
		const name = `${base}-${n}`
		if (!taken.has(name)) return name
	}
}

export type ByokKeyKind = 'cloudflare' | 'provider'

export interface ByokKeyFormState {
	kind: ByokKeyKind
	provider: string
	apiKey: string
	/** `cloudflare` only. */
	accountId: string
	cloudflareGatewayId: string
	gatewayToken: string
	/** `provider` only: a gateway on the deployment's account, and the endpoint requests go to. */
	gatewayId: string
	baseUrl: string
}

export type ByokKeyProblems = Record<Exclude<keyof ByokKeyFormState, 'kind'>, string | null>

export const NO_BYOK_KEY_PROBLEMS: ByokKeyProblems = {
	provider: null,
	apiKey: null,
	accountId: null,
	cloudflareGatewayId: null,
	gatewayToken: null,
	gatewayId: null,
	baseUrl: null,
}

export function initialByokKeyForm(kind: ByokKeyKind = 'provider'): ByokKeyFormState {
	return {
		kind,
		provider: '',
		apiKey: '',
		accountId: '',
		cloudflareGatewayId: '',
		gatewayToken: '',
		gatewayId: '',
		baseUrl: '',
	}
}

/** An empty form for a new Cloudflare AI Gateway, under a name that is still free. */
export function cloudflareKeyForm(existingProviders: readonly string[]): ByokKeyFormState {
	return {
		...initialByokKeyForm('cloudflare'),
		provider: freeProviderName(CLOUDFLARE_GATEWAY_PROVIDER, existingProviders),
		cloudflareGatewayId: CLOUDFLARE_DEFAULT_GATEWAY_ID,
	}
}

/**
 * The form that rotates a saved key. A gateway saved with one provider's own path (such as `/openai`) keeps
 * its base URL as it is, so the agents that use it keep working.
 */
export function rotateKeyForm(key: OrgProviderKeyMetadata): ByokKeyFormState {
	const gateway = parseCloudflareGatewayUrl(key.baseUrl)
	return gateway?.unified
		? {
				...initialByokKeyForm('cloudflare'),
				provider: key.provider,
				accountId: gateway.accountId,
				cloudflareGatewayId: gateway.gatewayId,
			}
		: {
				...initialByokKeyForm(),
				provider: key.provider,
				gatewayId: key.gatewayId ?? '',
				baseUrl: key.baseUrl ?? '',
			}
}

function isValidHttpUrl(value: string): boolean {
	try {
		const url = new URL(value)
		return url.protocol === 'http:' || url.protocol === 'https:'
	} catch {
		return false
	}
}

const lineProblem = (value: string, name: string) =>
	/[\r\n]/.test(value.trim()) ? `The ${name} must be a single line.` : null

function endpointProblem(form: ByokKeyFormState): string | null {
	const provider = form.provider.trim()
	const baseUrl = form.baseUrl.trim()
	if (!baseUrl) {
		// Only a known vendor has an API of its own to fall back to.
		return !byokProviderNameProblem(provider) && !isByokVendor(provider) && !form.gatewayId.trim()
			? 'A provider of your own needs a base URL: the endpoint of your gateway.'
			: null
	}
	if (/[<>]/.test(baseUrl)) return 'Replace the <placeholders> in the URL with your own values.'
	return isValidHttpUrl(baseUrl) ? null : 'Enter a valid URL (e.g. https://api.minimax.io/v1).'
}

export function byokKeyProblems(
	form: ByokKeyFormState,
	/** Names already saved, when adding: a new key under one of them would replace it. */
	existingProviders: readonly string[] = [],
): ByokKeyProblems {
	const provider = form.provider.trim()
	const shared = {
		...NO_BYOK_KEY_PROBLEMS,
		provider:
			byokProviderNameProblem(provider) ??
			(existingProviders.includes(provider)
				? `A key named ${provider} is already saved. Rotate it, or use another name (e.g. ${freeProviderName(provider, existingProviders)}) to add another.`
				: null),
		apiKey: lineProblem(form.apiKey, 'key'),
	}
	if (form.kind === 'cloudflare') {
		return {
			...shared,
			accountId: cloudflareAccountIdProblem(form.accountId.trim()),
			cloudflareGatewayId: cloudflareGatewayIdProblem(form.cloudflareGatewayId.trim()),
			gatewayToken:
				!form.gatewayToken.trim() && !form.apiKey.trim()
					? 'Enter a gateway token, a provider key, or both.'
					: lineProblem(form.gatewayToken, 'token'),
		}
	}
	return {
		...shared,
		apiKey: form.apiKey.trim() ? shared.apiKey : 'Enter the provider key.',
		gatewayId:
			form.gatewayId.trim().length > 64 ? 'Gateway ID must be 64 characters or fewer.' : null,
		baseUrl: endpointProblem(form),
	}
}

/** What a filled-in form saves or tests. */
export function byokKeyRequest(form: ByokKeyFormState): ByokKeyRequest {
	const provider = form.provider.trim()
	const apiKey = form.apiKey.trim() || null
	if (form.kind === 'cloudflare') {
		return {
			provider,
			apiKey,
			gatewayToken: form.gatewayToken.trim() || null,
			gatewayId: null,
			baseUrl: cloudflareGatewayBaseUrl({
				accountId: form.accountId.trim(),
				gatewayId: form.cloudflareGatewayId.trim(),
			}),
		}
	}
	return {
		provider,
		apiKey,
		gatewayToken: null,
		gatewayId: form.gatewayId.trim() || null,
		baseUrl: form.baseUrl.trim() || null,
	}
}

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
