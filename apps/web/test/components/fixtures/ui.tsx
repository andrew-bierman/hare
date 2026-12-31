// The shadcn primitives where member and integration data reaches them, composed as the app does.
import { BotIcon, LinkIcon, MailIcon, ShieldAlertIcon, UserIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { vi } from 'vitest'
import { userEvent } from 'vitest/browser'
import { AppShell } from '@/components/app-shell'
import { ChatErrorAlert } from '@/components/chat/chat-banners'
import { CommandPaletteDialog } from '@/components/command-palette-dialog'
import { ConfirmDialog } from '@/components/confirm-button'
import { DailyBarChart } from '@/components/daily-bar-chart'
import { LoadError } from '@/components/load-error'
import { ModelCombobox } from '@/components/model-combobox'
import { NavUser } from '@/components/nav-user'
import { OrgSwitcher } from '@/components/org-switcher'
import { SiteHeader } from '@/components/site-header'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog'
import {
	Field,
	FieldContent,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
	FieldLegend,
	FieldSet,
	FieldTitle,
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemFooter,
	ItemGroup,
	ItemMedia,
	ItemTitle,
} from '@/components/ui/item'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@/components/ui/select'
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from '@/components/ui/sheet'
import { SidebarProvider } from '@/components/ui/sidebar'
import { Toaster } from '@/components/ui/sonner'
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Toggle } from '@/components/ui/toggle'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { VoiceCallProvider } from '@/components/voice-call'
import { orgByok } from '@/lib/byok'
import type { ApiRoute, Fixture } from '../fixture'
import {
	ISO_DATE,
	LONG_EMAIL,
	LONG_FILENAME,
	LONG_ID,
	LONG_MODEL,
	LONG_NAME,
	LONG_SENTENCE,
	LONG_TOOL,
	LONG_URL,
	LONG_WORD,
	many,
	SPACED_NAME,
} from '../hostile'

async function find(selector: string, text?: string): Promise<HTMLElement> {
	return vi.waitFor(() => {
		const found = [...document.querySelectorAll<HTMLElement>(selector)].find(
			(el) => !text || el.textContent.includes(text),
		)
		if (!found) throw new Error(`no ${selector} with ${text}`)
		return found
	})
}

const click = async (selector: string, text?: string) => userEvent.click(await find(selector, text))

const orgs = many(12, (i) => ({
	id: `org_${i}`,
	name: `${i} ${i % 2 ? LONG_NAME : SPACED_NAME}`,
	slug: `org-${i}`,
	createdAt: ISO_DATE,
}))
const agents = many(12, (i) => ({
	id: `agent_${i}`,
	name: `${i} ${i % 2 ? LONG_NAME : SPACED_NAME}`,
	status: i % 3 ? 'active' : 'suspended',
	modelId: LONG_MODEL,
}))
const api: ApiRoute[] = [
	[/organization\/list/, orgs],
	[/organization\/get-full-organization/, orgs[1]],
	[/\/agents/, { agents }],
]
const user = { name: LONG_NAME, email: LONG_EMAIL, image: null }

const shell = (children: ReactNode) => (
	<VoiceCallProvider>
		<SidebarProvider>
			<div className="w-64 max-w-full">{children}</div>
		</SidebarProvider>
	</VoiceCallProvider>
)

const combobox = (selected: string) => () => (
	<ModelCombobox
		id="model"
		kind="chat"
		value={`${LONG_MODEL}-0`}
		models={many(20, (i) => ({
			id: `${LONG_MODEL}-${i}`,
			label: i ? LONG_NAME : selected,
			detail: LONG_SENTENCE,
		}))}
		byokModels={[]}
		byok={orgByok('o', [])}
		onChange={() => {}}
	/>
)

const inspectorTabs = (
	<Tabs value="apps" className="flex min-h-0 flex-1 flex-col gap-0">
		<div className="shrink-0 border-b px-4 py-2">
			<TabsList className="w-full">
				<TabsTrigger value="setup">Setup</TabsTrigger>
				<TabsTrigger value="apps" className="gap-1.5">
					Apps
					<Badge variant="secondary" className="tabular-nums">
						12/12
					</Badge>
				</TabsTrigger>
				<TabsTrigger value="memory">Memory</TabsTrigger>
				<TabsTrigger value="files">Files</TabsTrigger>
			</TabsList>
		</div>
		<TabsContent value="apps">Apps</TabsContent>
	</Tabs>
)

const inspector = (tabs: ReactNode) => (
	<Sheet open>
		<SheetContent className="w-full gap-0 sm:max-w-xl">
			<SheetHeader className="min-w-0 border-b">
				<SheetTitle className="min-w-0 pr-8 wrap-anywhere">{LONG_NAME}</SheetTitle>
				<SheetDescription>Changes apply to the next message.</SheetDescription>
			</SheetHeader>
			{tabs}
		</SheetContent>
	</Sheet>
)

export const fixtures: Fixture[] = [
	{
		file: 'ui/alert.tsx',
		render: () => (
			<ChatErrorAlert
				agentName={LONG_NAME}
				errorText={LONG_SENTENCE}
				rawMessage={`${LONG_URL} ${LONG_ID}`}
				onRetry={() => {}}
			/>
		),
		act: () => click('button', 'Details'),
		ready: LONG_ID,
	},
	{
		file: 'ui/avatar.tsx',
		render: () => shell(<NavUser user={user} isPlatformAdmin={false} />),
		ready: LONG_EMAIL,
	},
	{
		file: 'ui/dropdown-menu.tsx',
		state: 'user menu',
		render: () => shell(<NavUser user={user} isPlatformAdmin={false} />),
		act: () => click('button'),
		ready: 'Delete account',
	},
	{
		file: 'ui/dropdown-menu.tsx',
		state: 'organization switcher',
		render: () => shell(<OrgSwitcher />),
		api,
		act: async () => {
			await click('button')
		},
		ready: LONG_NAME,
	},
	{
		// The paused code run's title, whose connector name comes from the integration.
		file: 'ui/badge.tsx',
		render: () => (
			<Alert className="flex flex-col gap-2">
				<AlertDescription className="inline">
					<div className="flex flex-wrap items-center gap-2">
						<ShieldAlertIcon className="size-4 shrink-0" />
						<span>Allow this code to run {LONG_TOOL}?</span>
						<Badge variant="outline" className="font-mono text-[10px]">
							{LONG_NAME}
						</Badge>
						<Badge variant="secondary" className="text-[10px] tabular-nums">
							Step #12
						</Badge>
					</div>
				</AlertDescription>
			</Alert>
		),
		ready: LONG_NAME,
	},
	{
		file: 'ui/button.tsx',
		render: combobox(LONG_NAME),
		ready: LONG_NAME,
	},
	{
		file: 'ui/popover.tsx',
		render: combobox('GPT'),
		act: () => click('button'),
		ready: LONG_SENTENCE,
	},
	{
		file: 'ui/command.tsx',
		render: () => (
			<SidebarProvider>
				<CommandPaletteDialog
					open
					onOpenChange={() => {}}
					orgId="o"
					isPlatformAdmin
					pathname="/"
					routeAgentId="agent_1"
					onOpenShortcuts={() => {}}
				/>
			</SidebarProvider>
		),
		api,
		ready: LONG_NAME,
	},
	{
		// The invite page's card.
		file: 'ui/card.tsx',
		render: () => (
			<div className="flex w-full max-w-sm flex-col gap-6">
				<Card>
					<CardHeader className="text-center">
						<CardTitle className="text-xl">Join {LONG_NAME}</CardTitle>
						<CardDescription>You have been invited to join as a member.</CardDescription>
					</CardHeader>
					<CardContent>
						<Button className="w-full">Accept invite</Button>
					</CardContent>
				</Card>
			</div>
		),
		ready: LONG_NAME,
	},
	{
		file: 'ui/chart.tsx',
		render: () => (
			<DailyBarChart
				title="Token activity"
				description="987.7M in · 654.3M out (America/Argentina/ComodRivadavia days)"
				valueName="Tokens"
				data={many(30, (i) => ({
					date: `2026-12-${String(i + 1).padStart(2, '0')}`,
					value: 987_654_321 + i,
					label: '987.7M tokens',
					note: '123.5K runs',
				}))}
				formatTick={(value) => `${Math.round(value / 1_000_000)}M`}
			/>
		),
		act: async () => userEvent.hover(await find('.recharts-wrapper')),
		ready: { selector: '.recharts-tooltip-wrapper span' },
	},
	{
		file: 'ui/dialog.tsx',
		state: 'long body',
		render: () => (
			<Dialog open>
				<DialogContent>
					<DialogHeader>
						<DialogTitle className="break-words">{SPACED_NAME}</DialogTitle>
						<DialogDescription className="break-words">
							{many(60, () => SPACED_NAME).join('. ')}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline">Cancel</Button>
						<Button>Confirm</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		),
		ready: SPACED_NAME,
	},
	{
		file: 'ui/dialog.tsx',
		state: 'confirm',
		render: () => (
			<ConfirmDialog
				open
				onOpenChange={() => {}}
				label="Delete"
				title={`Delete ${LONG_FILENAME}?`}
				description={`${LONG_FILENAME} will be deleted. This cannot be undone.`}
				onConfirm={() => {}}
			/>
		),
		ready: LONG_FILENAME,
	},
	{
		file: 'ui/empty.tsx',
		render: () => (
			<LoadError
				title="Could not load this agent"
				query={{
					error: new Error(`${LONG_SENTENCE} ${LONG_ID}`),
					isFetching: false,
					refetch: () => {},
				}}
			/>
		),
		ready: LONG_ID,
	},
	{
		// An MCP server's elicitation form: the server names the fields and writes their help.
		file: 'ui/field.tsx',
		render: () => (
			<FieldGroup className="max-h-64 min-w-0 gap-3 overflow-y-auto">
				{many(5, (i) => (
					<Field key={i} className="min-w-0">
						<FieldLabel htmlFor={`f${i}`} className="min-w-0 wrap-anywhere">
							{LONG_ID}
						</FieldLabel>
						<Input id={`f${i}`} />
						<FieldDescription className="min-w-0 wrap-anywhere">{LONG_SENTENCE}</FieldDescription>
					</Field>
				))}
			</FieldGroup>
		),
		ready: LONG_ID,
	},
	{
		// A server's error under a form field, as the create organization dialog shows it.
		file: 'ui/field.tsx',
		state: 'error',
		render: () => (
			<FieldGroup className="py-4">
				<Field>
					<FieldLabel htmlFor="org-name">Name</FieldLabel>
					<Input id="org-name" />
					<FieldError>{`Request to ${LONG_URL} failed`}</FieldError>
				</Field>
			</FieldGroup>
		),
		ready: 'Request to',
	},
	{
		// The new agent dialog's template choices.
		file: 'ui/radio-group.tsx',
		render: () => (
			<FieldSet>
				<FieldLegend>Template</FieldLegend>
				<RadioGroup value="0">
					{many(5, (i) => (
						<FieldLabel key={i} htmlFor={`t${i}`}>
							<Field orientation="horizontal">
								<FieldContent>
									<FieldTitle>{SPACED_NAME}</FieldTitle>
									<FieldDescription>{`${SPACED_NAME}. ${SPACED_NAME}.`}</FieldDescription>
								</FieldContent>
								<RadioGroupItem value={String(i)} id={`t${i}`} />
							</Field>
						</FieldLabel>
					))}
				</RadioGroup>
			</FieldSet>
		),
		ready: SPACED_NAME,
	},
	{
		file: 'ui/input.tsx',
		render: () => (
			<Field>
				<FieldLabel htmlFor="link">Copy this link yourself</FieldLabel>
				<Input id="link" readOnly value={LONG_URL} />
			</Field>
		),
		ready: LONG_URL,
	},
	{
		file: 'ui/textarea.tsx',
		render: () => (
			<Field>
				<FieldLabel htmlFor="instructions">Instructions</FieldLabel>
				<Textarea id="instructions" defaultValue={`${LONG_ID}\n${LONG_SENTENCE}`} />
			</Field>
		),
		ready: LONG_ID,
	},
	{
		// The command search inside its input group.
		file: 'ui/input-group.tsx',
		render: combobox('GPT'),
		act: async () => {
			await click('button')
			await userEvent.fill(await find('[data-slot="command-input"]'), `${LONG_ID}`)
		},
		ready: LONG_ID,
	},
	{
		// The members page: people and pending invites.
		file: 'ui/item.tsx',
		render: () => (
			<ItemGroup>
				<Item variant="outline">
					<ItemMedia>
						<Avatar className="size-8">
							<AvatarFallback>
								<UserIcon className="size-4" />
							</AvatarFallback>
						</Avatar>
					</ItemMedia>
					<ItemContent>
						<ItemTitle title={LONG_NAME}>{LONG_NAME}</ItemTitle>
						<ItemDescription>{LONG_EMAIL}</ItemDescription>
					</ItemContent>
					<ItemActions>
						<Badge>Owner</Badge>
						<Button variant="ghost" size="icon-sm" aria-label="Actions">
							<BotIcon />
						</Button>
					</ItemActions>
				</Item>
				{[LONG_EMAIL, null].map((email) => (
					<Item key={String(email)} variant="outline">
						<ItemMedia variant="icon">{email ? <MailIcon /> : <LinkIcon />}</ItemMedia>
						<ItemContent>
							<ItemTitle>{email ?? 'Member invite'}</ItemTitle>
							<ItemDescription>Expires Dec 30, 2026, 12:34 PM</ItemDescription>
						</ItemContent>
						<ItemActions className="basis-full sm:basis-auto">
							<Badge variant="outline">Member</Badge>
							<Button variant="outline" size="sm">
								Copy
							</Button>
							<Button variant="outline" size="sm">
								Revoke
							</Button>
						</ItemActions>
						<ItemFooter>
							<Field>
								<FieldLabel>Copy this link yourself</FieldLabel>
								<Input readOnly value={LONG_URL} />
							</Field>
						</ItemFooter>
					</Item>
				))}
			</ItemGroup>
		),
		ready: LONG_EMAIL,
	},
	{
		// The OAuth consent page's organization picker.
		file: 'ui/select.tsx',
		render: () => (
			<div className="max-w-sm">
				<Select value="org_1">
					<SelectTrigger className="w-full">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						{orgs.map((org) => (
							<SelectItem key={org.id} value={org.id}>
								{org.name}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
		),
		act: () => click('[data-slot="select-trigger"]'),
		ready: { selector: '[data-slot="select-content"]' },
	},
	{
		// The agent inspector: the agent's name over its tabs.
		file: 'ui/sheet.tsx',
		render: () => inspector(null),
		ready: LONG_NAME,
	},
	{
		file: 'ui/tabs.tsx',
		render: () => inspector(inspectorTabs),
		ready: '12/12',
	},
	{
		file: 'ui/sidebar.tsx',
		render: () => (
			<VoiceCallProvider>
				<AppShell user={user} orgId="o" isPlatformAdmin>
					<SiteHeader title={LONG_NAME}>
						<Button size="sm">New agent</Button>
					</SiteHeader>
				</AppShell>
			</VoiceCallProvider>
		),
		api,
		act: async () => {
			const trigger = await find('[data-sidebar="trigger"], [data-slot="sidebar-trigger"]')
			if (window.innerWidth < 768) await userEvent.click(trigger)
		},
		ready: LONG_EMAIL,
	},
	{
		file: 'ui/sonner.tsx',
		render: () => <Toaster />,
		act: async () => {
			await find('section')
			toast.success(`Uploaded "${LONG_FILENAME}".`, { duration: Number.POSITIVE_INFINITY })
		},
		ready: LONG_FILENAME,
	},
	{
		// Usage: today's spend by agent.
		file: 'ui/table.tsx',
		render: () => (
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Agent</TableHead>
						<TableHead className="hidden w-36 sm:table-cell">Share</TableHead>
						<TableHead className="text-right">Spend (USD)</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{many(5, (i) => (
						<TableRow key={i}>
							<TableCell className="whitespace-normal break-words">
								<a href="/" className="font-medium hover:underline">
									{LONG_WORD}
								</a>
							</TableCell>
							<TableCell className="hidden sm:table-cell">100%</TableCell>
							<TableCell className="text-right tabular-nums">$987,654.321000</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		),
		ready: LONG_WORD,
	},
	{
		// A workflow step's "Runs after": step ids the member typed (32 characters at most).
		file: 'ui/toggle.tsx',
		render: () => (
			<div className="flex flex-wrap gap-2">
				{many(8, (i) => (
					<Toggle key={i} variant="outline" size="sm">
						{`summarize_quarterly_financial_${i}`}
					</Toggle>
				))}
			</div>
		),
		ready: 'summarize_quarterly_financial_7',
	},
	{
		// The provider key form's choice.
		file: 'ui/toggle-group.tsx',
		render: () => (
			<ToggleGroup type="single" variant="outline" className="flex-wrap" value="provider">
				<ToggleGroupItem value="cloudflare">Cloudflare AI Gateway</ToggleGroupItem>
				<ToggleGroupItem value="provider">Provider key or custom gateway</ToggleGroupItem>
			</ToggleGroup>
		),
		ready: 'Provider key or custom gateway',
	},
]
