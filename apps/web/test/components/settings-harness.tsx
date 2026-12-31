// Wrappers the settings fixtures need: the settings form, the `_app` route context and the agent socket.
import { type AgentDefinition, AgentDefinitionV1 } from '@hare/definition'
import {
	createMemoryHistory,
	createRootRoute,
	createRoute,
	createRouter,
	Outlet,
	RouterProvider,
} from '@tanstack/react-router'
import { type ReactNode, Suspense } from 'react'
import { vi } from 'vitest'
import {
	type RenderAdvancedGroup,
	type SettingsForm,
	useSettingsForm,
} from '@/components/agent-settings/settings-form'
import { AdvancedGroup } from '@/components/settings-groups'
import { HareAgentProvider } from '@/lib/hare-chat'
import type { ApiRoute } from './fixture'
import { ISO_DATE, LONG_ID, LONG_MODEL, LONG_NAME, LONG_URL, SPACED_NAME, many } from './hostile'

/** A real 32 character server or worker slug, the longest the schema takes. */
export const SLUG = 'enterprise-analytics-diagnostics'
export const STEP_ID = 'collect_enterprise_telemetry_all'
export const WORKFLOW_NAME = 'quarterly-enterprise-finance-reconciliation-all'
/** A gateway model id as a member's own LiteLLM gateway names it. */
export const BYOK_MODEL =
	'mylitellm/bedrock/anthropic.claude-extremely-long-model-identifier-v2-experimental-preview'
export const MODEL_LABEL = 'Llama 4 Scout 17B 16E Instruct FP8 Experimental Preview (Enterprise)'
export const CHAT_ID = '@cf/meta/llama-4-scout-17b-16e-instruct'

export function definitionOf(overrides: Record<string, unknown> = {}): AgentDefinition {
	return AgentDefinitionV1.parse({
		name: LONG_NAME,
		instructions: `${SPACED_NAME} ${LONG_URL}`,
		model: { id: CHAT_ID },
		...overrides,
	})
}

const chatModel = (id: string, label: string) => ({
	id,
	label,
	price: { input: 123_456_789, output: 987_654_321 },
	contextWindow: 1_048_576,
	efforts: ['low', 'medium', 'high'],
	supportsReasoning: true,
	deprecationDate: '2027-01-31',
})

const voiceModel = (id: string, label: string) => ({
	id,
	label,
	price: { 'per 1k characters': 15_000, 'per audio minute generated': 123_456_789 },
	speakers: [LONG_NAME.toLowerCase(), 'asteria'],
})

const byokModel = (id: string) => ({ id, label: id, provider: 'mylitellm', hasKey: false })

export const OPTIONS = {
	chat: [chatModel(CHAT_ID, MODEL_LABEL), chatModel(LONG_MODEL, LONG_MODEL)],
	tts: [voiceModel('@cf/deepgram/aura-2-en', MODEL_LABEL)],
	stt: [voiceModel('@cf/deepgram/nova-3', MODEL_LABEL)],
	byok: {
		chat: [byokModel(BYOK_MODEL)],
		tts: [byokModel(BYOK_MODEL)],
		stt: [byokModel(BYOK_MODEL)],
		live: [byokModel(BYOK_MODEL)],
	},
} as never

export const BYOK = {
	orgId: 'o',
	activeProviders: new Set<string>(),
	unifiedGateways: new Set<string>(),
} as never

export const ORG_AGENTS = many(4, (index) => ({
	id: index === 0 ? 'a' : `agent_${index}`,
	name: index === 2 ? SPACED_NAME : `${index}${LONG_NAME}`,
	status: index === 3 ? 'suspended' : 'active',
	modelId: index === 2 ? CHAT_ID : BYOK_MODEL,
}))

export const APP_API: ApiRoute[] = [
	[/^GET .*\/agents\/options/, { models: [{ id: CHAT_ID, label: MODEL_LABEL }] }],
	[/^GET .*\/agents\/[^/]+\/settings/, { options: OPTIONS }],
	[/^GET .*\/orgs\/o\/agents(\?|$)/, { agents: ORG_AGENTS }],
	[/^GET .*\/provider-keys/, []],
	[/^POST .*\/connect-token/, { token: 'token' }],
	[
		/^GET .*\/secret/,
		{
			configured: true,
			headerName: `X-${'Enterprise-Authorization-'.repeat(3)}Key`,
			updatedAt: ISO_DATE,
		},
	],
]

/** The settings form with every collapsible group open, as the settings tabs hold the sections. */
function SettingsFormHost({
	definition,
	children,
}: {
	definition: AgentDefinition
	children: (form: SettingsForm, advancedGroup: RenderAdvancedGroup) => ReactNode
}) {
	const form = useSettingsForm({ definition, save: async () => {}, onInvalid: () => {} })
	const advancedGroup: RenderAdvancedGroup = ({ group, children }) => (
		<AdvancedGroup
			group={group}
			open
			onOpenChange={() => {}}
			customized={12}
			hasProblem={false}
			disabled={false}
		>
			{children}
		</AdvancedGroup>
	)
	return <form className="flex flex-col gap-6">{children(form, advancedGroup)}</form>
}

export function inForm(
	definition: AgentDefinition,
	children: (form: SettingsForm, advancedGroup: RenderAdvancedGroup) => ReactNode,
) {
	return <SettingsFormHost definition={definition}>{children}</SettingsFormHost>
}

/** A router with the `_app` route some sections read the session from. */
export function inApp(node: ReactNode) {
	const rootRoute = createRootRoute({ component: Outlet })
	const app = createRoute({
		getParentRoute: () => rootRoute,
		id: '_app',
		beforeLoad: () => ({ session: { session: { activeOrganizationId: 'o' }, user: { id: 'u' } } }),
		component: Outlet,
	})
	const index = createRoute({ getParentRoute: () => app, path: '/', component: () => node })
	const router = createRouter({
		routeTree: rootRoute.addChildren([app.addChildren([index])]),
		history: createMemoryHistory({ initialEntries: ['/'] }),
	})
	return <RouterProvider router={router as never} />
}

/** Stands in for the HareChat socket: opens at once and answers each callable from `replies`. */
export function inAgent(replies: Record<string, unknown>, node: ReactNode) {
	class FakeSocket extends EventTarget {
		static readonly CONNECTING = 0
		static readonly OPEN = 1
		static readonly CLOSING = 2
		static readonly CLOSED = 3
		readyState = 0
		binaryType = 'blob'
		bufferedAmount = 0
		protocol = ''
		extensions = ''
		constructor(readonly url: string) {
			super()
			setTimeout(() => {
				this.readyState = 1
				this.dispatchEvent(new Event('open'))
				this.receive({ type: 'cf_agent_identity', name: 'a.u', agent: 'hare-chat' })
			})
		}
		receive(frame: unknown) {
			this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(frame) }))
		}
		send(data: string) {
			const frame = JSON.parse(data) as { type: string; id: string; method: string }
			if (frame.type !== 'rpc') return
			const result = replies[frame.method] ?? []
			setTimeout(() =>
				this.receive({ type: 'rpc', id: frame.id, success: true, done: true, result }),
			)
		}
		close() {
			this.readyState = 3
		}
	}
	vi.stubGlobal('WebSocket', FakeSocket)
	return (
		<Suspense fallback={null}>
			<HareAgentProvider agentId="a" userId="u">
				{node}
			</HareAgentProvider>
		</Suspense>
	)
}

const server = (name: string) => ({ name, url: `${LONG_URL}/${LONG_ID}/mcp` })
export const SERVERS = [server(SLUG), server('failing-server'), server('sign-in-server')]

const status = (name: string, state: string, extra: Record<string, unknown> = {}) => ({
	name,
	url: LONG_URL,
	state,
	authUrl: null,
	error: null,
	...extra,
})

export const STATUSES = [
	status(SLUG, 'ready', { toolCount: 1234, authState: 'authenticated' }),
	status('failing-server', 'failed', { error: `Upstream refused the request: ${LONG_URL}` }),
	status('sign-in-server', 'authenticating', { authUrl: LONG_URL }),
]
