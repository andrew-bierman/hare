// Agent and organization settings controls, and their pickers and dialogs.
import { AgentDefinitionV1 } from '@hare/definition'
import { page } from 'vitest/browser'
import { BrowserEngineField } from '@/components/browser-engine-field'
import { ByokKeyFields } from '@/components/byok-key-form'
import { ByokKeysCard, ByokKeysCardView } from '@/components/byok-keys'
import { McpHeaderSecretFields } from '@/components/mcp-header-secret-fields'
import { McpHeaderSecretControlView } from '@/components/mcp-header-secrets'
import { McpToolsInspectorDialog } from '@/components/mcp-tools-dialog'
import { ModelCombobox } from '@/components/model-combobox'
import { NewAgentDialog } from '@/components/new-agent-dialog'
import { useAppForm } from '@/components/settings-fields'
import { AdvancedGroup, SettingsSection } from '@/components/settings-groups'
import { TimeZoneCombobox } from '@/components/timezone-combobox'
import { byokKeyProblems, cloudflareKeyForm, initialByokKeyForm } from '@/lib/byok-key-form'
import type { Fixture } from '../fixture'
import { ISO_DATE, LONG_ID, LONG_MODEL, LONG_NAME, LONG_SENTENCE } from '../hostile'
import { LONG_TOOL, LONG_URL, LONG_WORD, many, SPACED_NAME } from '../hostile'
import { inPage } from './in-shell'

const ACCOUNT = '0123456789abcdef0123456789abcdef'
const PROVIDER = 'enterprise-production-multi-region-gateway'
/** The longest provider and MCP server names their schemas take. */
const LONG_PROVIDER = 'enterprise-production-multi-region-analytics-orchestration-llm-1'
const SERVER = 'enterprise-analytics-diagnostics'
const HEADER = 'X-Enterprise-Production-Analytics-Gateway-Authorization-Token'
const noop = () => {}

const savedKey = (index: number, provider: string, baseUrl: string | null) => ({
	id: `key_${index}`,
	organizationId: 'o',
	provider,
	last4: 'wxyz',
	gatewayId: index === 1 ? `${PROVIDER}-hosted` : null,
	baseUrl,
	status: index === 2 ? ('revoked' as const) : ('active' as const),
	verifiedAt: ISO_DATE,
	rotatedAt: null,
	createdBy: null,
	createdAt: ISO_DATE,
	updatedAt: ISO_DATE,
})

const keys = [
	savedKey(0, PROVIDER, `https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/${PROVIDER}/compat`),
	savedKey(1, 'anthropic', LONG_URL),
	savedKey(2, 'openai', `https://gateway.ai.cloudflare.com/v1/${ACCOUNT}/${PROVIDER}/openai`),
	savedKey(3, LONG_PROVIDER, null),
]

const longForm = {
	...initialByokKeyForm(),
	provider: LONG_PROVIDER,
	apiKey: LONG_ID,
	baseUrl: `not a url ${LONG_URL}`,
	gatewayId: LONG_ID,
}

const models = many(20, (i) => ({
	id: `${LONG_MODEL}-${i}`,
	label: i % 2 ? `${SPACED_NAME} ${i}` : `${LONG_NAME}${i}`,
	detail: `Workers AI · $123.45 in · $987.65 out / 1M tokens ${LONG_MODEL}`,
}))

const byok = {
	orgId: 'o',
	activeProviders: new Set<string>(),
	unifiedGateways: new Set<string>(),
} as never

const mcpStatus = {
	name: SERVER,
	url: LONG_URL,
	state: 'ready' as const,
	authUrl: null,
	error: null,
	transport: 'streamable-http' as const,
	authState: 'authenticated' as const,
	lastConnectedAt: ISO_DATE,
	toolCount: 30,
	tools: many(30, (i) => `${LONG_TOOL}_${i}`),
	recentToolsUsed: [`${LONG_TOOL}_3`],
}

const newAgentApi: Fixture['api'] = [
	[
		/^GET .*\/agents\/options/,
		{
			templates: many(7, (i) => ({
				id: `t${i}`,
				title: i % 2 ? SPACED_NAME : LONG_NAME,
				description: LONG_SENTENCE,
				modelId: `${LONG_MODEL}-0`,
			})),
			models: many(3, (i) => ({
				id: `${LONG_MODEL}-${i}`,
				label: LONG_NAME,
				price: { input: 123_456_789, output: 987_654_321 },
			})),
			byokModels: [],
		},
	],
	[/^GET .*\/provider-keys/, keys],
]

function Fields() {
	const form = useAppForm({
		defaultValues: { url: LONG_URL, prompt: LONG_SENTENCE, max: 123_456_789_012, model: 'long' },
	})
	return (
		<SettingsSection title="Model" description="The model that answers, and its limits.">
			<form.AppField name="url">
				{(f) => <f.TextField label="Server URL" hint="Where requests are sent." />}
			</form.AppField>
			<form.AppField name="prompt">
				{(f) => <f.TextField label="Instructions" multiline />}
			</form.AppField>
			<form.AppField name="max">
				{(f) => (
					<f.NumberField label="Max output tokens" warning={`Above the limit of ${LONG_MODEL}`} />
				)}
			</form.AppField>
			<form.AppField name="model">
				{(f) => (
					<f.SelectField
						label="Fallback model"
						options={[{ value: 'long', label: `${LONG_NAME} · ${LONG_MODEL}` }]}
					/>
				)}
			</form.AppField>
		</SettingsSection>
	)
}

export const fixtures: Fixture[] = [
	{
		file: 'byok-keys.tsx',
		state: 'saved keys',
		render: () => inPage(<ByokKeysCard orgId="o" />),
		api: [[/^GET .*\/provider-keys/, keys]],
		ready: LONG_PROVIDER,
	},
	{
		file: 'byok-keys.tsx',
		state: 'rotate failed',
		render: () =>
			inPage(
				<ByokKeysCardView
					keys={[]}
					form={longForm}
					showProblems
					rotatingProvider={LONG_PROVIDER}
					feedback={{ kind: 'error', message: LONG_SENTENCE }}
				/>,
			),
		ready: LONG_URL,
	},
	{
		file: 'byok-keys.tsx',
		state: 'delete dialog',
		render: () => inPage(<ByokKeysCard orgId="o" />),
		api: [[/^GET .*\/provider-keys/, [keys[3]]]],
		act: async () => {
			await page.getByRole('button', { name: 'Delete' }).click()
		},
		ready: { selector: '[role="dialog"]' },
	},
	{
		file: 'byok-key-form.tsx',
		state: 'provider',
		render: () =>
			inPage(
				<ByokKeyFields
					form={longForm}
					problems={byokKeyProblems(longForm, [LONG_PROVIDER])}
					disabled={false}
					rotating={false}
					savedProviders={[]}
					onChange={noop}
					onSubmit={noop}
				/>,
			),
		ready: LONG_URL,
	},
	{
		file: 'byok-key-form.tsx',
		state: 'cloudflare',
		render: () => {
			const form = {
				...cloudflareKeyForm([]),
				provider: LONG_PROVIDER,
				accountId: LONG_ID,
				cloudflareGatewayId: LONG_ID,
			}
			return inPage(
				<ByokKeyFields
					form={form}
					problems={byokKeyProblems(form, [])}
					disabled={false}
					rotating={false}
					savedProviders={[]}
					onChange={noop}
					onSubmit={noop}
				/>,
			)
		},
		ready: LONG_PROVIDER,
	},
	{
		file: 'browser-engine-field.tsx',
		render: () => {
			const { tools } = AgentDefinitionV1.shape
			const value = tools.parse(undefined)
			return inPage(
				<BrowserEngineField
					id="engine"
					tools={{ ...value, browser: true, approval: { ...value.approval, browser: 'ask' } }}
					onChange={noop}
				/>,
			)
		},
		act: async () => {
			await page.getByRole('combobox').click()
		},
		ready: { selector: '[role="listbox"]' },
	},
	{
		file: 'mcp-header-secret-fields.tsx',
		render: () =>
			inPage(
				<McpHeaderSecretFields
					id="s"
					serverName={SERVER}
					headerName={HEADER}
					secret={LONG_ID}
					configured
					shownHeaderName={HEADER}
					locked={false}
					saving={false}
					clearing={false}
					visibleProblems={{ headerName: LONG_SENTENCE, secret: null }}
					submitOnEnter={noop}
				/>,
			),
		act: async () => {
			await page.getByRole('button', { name: 'Clear secret' }).click()
		},
		ready: { selector: '[role="dialog"]' },
	},
	{
		file: 'mcp-header-secrets.tsx',
		render: () =>
			inPage(
				<McpHeaderSecretControlView
					serverName={SERVER}
					status={{ configured: true, headerName: HEADER, updatedAt: ISO_DATE } as never}
					headerName={HEADER}
					secret=""
					feedback={{
						kind: 'success',
						message: `Saved static HTTP header secret for ${SERVER} (${HEADER}).`,
					}}
				/>,
			),
		ready: HEADER,
	},
	{
		file: 'mcp-tools-dialog.tsx',
		render: () => <McpToolsInspectorDialog status={mcpStatus} open onOpenChange={noop} />,
		ready: `${LONG_TOOL}_29`,
	},
	{
		file: 'model-combobox.tsx',
		state: 'open',
		render: () =>
			inPage(
				<ModelCombobox
					id="model"
					kind="chat"
					value={`${LONG_MODEL}-0`}
					models={models}
					byokModels={[]}
					byok={byok}
					onChange={noop}
				/>,
			),
		act: async () => {
			await page.getByRole('combobox').click()
		},
		ready: `${SPACED_NAME} 19`,
	},
	{
		file: 'new-agent-dialog.tsx',
		render: () => inPage(<NewAgentDialog orgId="o" />),
		api: newAgentApi,
		act: async () => {
			await page.getByRole('button', { name: 'New agent' }).click()
		},
		ready: LONG_URL,
	},
	{
		file: 'settings-fields.tsx',
		render: () => inPage(<Fields />),
		ready: LONG_URL,
	},
	{
		file: 'settings-groups.tsx',
		render: () =>
			inPage(
				<SettingsSection
					title="Connected apps"
					description={`Servers ${SPACED_NAME} can call.`}
					footer={
						<AdvancedGroup
							group="schedules"
							open
							onOpenChange={noop}
							customized={12}
							hasProblem
							disabled={false}
						>
							<p className="wrap-anywhere">{LONG_WORD}</p>
						</AdvancedGroup>
					}
				/>,
			),
		ready: LONG_WORD,
	},
	{
		file: 'timezone-combobox.tsx',
		render: () =>
			inPage(<TimeZoneCombobox value="America/Argentina/ComodRivadavia" onChange={noop} />),
		act: async () => {
			await page.getByRole('combobox').click()
		},
		ready: 'more timezones',
	},
]
