// The app shell, its menus and dialogs, and the member and account controls.
import { page, userEvent } from 'vitest/browser'
import { AppShell } from '@/components/app-shell'
import { AppSidebar } from '@/components/app-sidebar'
import { CommandPaletteProvider } from '@/components/command-palette'
import { CommandPaletteDialog } from '@/components/command-palette-dialog'
import { ConfirmButton } from '@/components/confirm-button'
import { KeyboardShortcutsDialog } from '@/components/keyboard-shortcuts-dialog'
import { LinkedAccounts } from '@/components/linked-accounts'
import { MemberMenu } from '@/components/member-menu'
import { NavUser } from '@/components/nav-user'
import { OrgSwitcher } from '@/components/org-switcher'
import { PinnedAgents } from '@/components/pinned-agents'
import { PushNotificationsCard } from '@/components/push-notifications'
import { SiteHeader } from '@/components/site-header'
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { VoiceCallProvider } from '@/components/voice-call'
import type { Fixture } from '../fixture'
import { ISO_DATE, LONG_EMAIL, LONG_MODEL, LONG_NAME, LONG_SENTENCE } from '../hostile'
import { LONG_URL, LONG_WORD, many, SPACED_NAME } from '../hostile'
import { inPage } from './in-shell'

const user = { name: LONG_NAME, email: LONG_EMAIL, image: null }

const orgs = many(12, (i) => ({
	id: i === 0 ? 'o' : `o${i}`,
	name: i % 2 ? `${SPACED_NAME} ${i}` : `${LONG_NAME}${i}`,
	slug: `org-${i}`,
	createdAt: ISO_DATE,
}))

const agents = many(15, (i) => ({
	id: `a${i}`,
	name: i % 2 ? `${SPACED_NAME} ${i}` : `${LONG_NAME}${i}`,
	status: i % 3 ? 'active' : 'suspended',
	modelId: LONG_MODEL,
}))

const api: Fixture['api'] = [
	[/^GET .*\/organization\/list/, orgs],
	[/^GET .*\/organization\/get-full-organization/, { ...orgs[0], members: [], invitations: [] }],
	[/^GET .*\/orgs\/o\/agents(\?|$)/, { role: 'owner', agents }],
]

/** The providers the root route and the app shell give the sidebar's parts. */
function InSidebar({ children }: { children: React.ReactNode }) {
	return (
		<VoiceCallProvider>
			<SidebarProvider>
				<div className="-m-4 w-72 bg-sidebar p-2">{children}</div>
			</SidebarProvider>
		</VoiceCallProvider>
	)
}

async function openSidebar() {
	if (window.innerWidth < 768) {
		await page.getByRole('button', { name: 'Toggle Sidebar' }).first().click()
	}
}

const openUserMenu = () =>
	page.getByRole('button', { name: new RegExp(LONG_EMAIL.slice(0, 20)) }).click()

async function openMemberMenu() {
	await page.getByRole('button', { name: `Actions for ${LONG_NAME}` }).click()
}

const member = (
	<div className="flex justify-end">
		<MemberMenu
			orgId="o"
			member={{ id: 'm1', name: LONG_NAME, email: LONG_EMAIL }}
			actions={{ roles: ['owner', 'admin'], canRemove: true, leave: 'no' }}
		/>
	</div>
)

const accounts = ['github', 'apple', 'credential'].map((providerId, i) => ({
	id: `acc${i}`,
	providerId,
	accountId: LONG_EMAIL,
	createdAt: ISO_DATE,
	updatedAt: ISO_DATE,
	scopes: [],
}))

export const fixtures: Fixture[] = [
	{
		file: 'app-shell.tsx',
		render: () => (
			<VoiceCallProvider>
				<div className="-m-4">
					<AppShell user={user} orgId="o" isPlatformAdmin>
						<SiteHeader title={LONG_NAME} />
						<p className="p-4 wrap-anywhere">{LONG_URL}</p>
					</AppShell>
				</div>
			</VoiceCallProvider>
		),
		api,
		ready: LONG_URL,
	},
	{
		file: 'app-sidebar.tsx',
		render: () => (
			<VoiceCallProvider>
				<div className="-m-4">
					<SidebarProvider>
						<CommandPaletteProvider orgId="o" isPlatformAdmin>
							<AppSidebar user={user} orgId="o" isPlatformAdmin variant="inset" />
							<SidebarInset>
								<SidebarTrigger />
							</SidebarInset>
						</CommandPaletteProvider>
					</SidebarProvider>
				</div>
			</VoiceCallProvider>
		),
		api,
		act: openSidebar,
		ready: LONG_EMAIL,
	},
	{
		file: 'command-palette.tsx',
		render: () => (
			<SidebarProvider>
				<CommandPaletteProvider orgId="o" isPlatformAdmin>
					<span>Workspace</span>
				</CommandPaletteProvider>
			</SidebarProvider>
		),
		api,
		act: async () => {
			await userEvent.keyboard('{Control>}j{/Control}')
		},
		ready: `${LONG_NAME}14`,
	},
	{
		file: 'command-palette-dialog.tsx',
		render: () => (
			<SidebarProvider>
				<CommandPaletteDialog
					open
					onOpenChange={() => {}}
					orgId="o"
					isPlatformAdmin
					pathname="/members"
					routeAgentId="a1"
					onOpenShortcuts={() => {}}
				/>
			</SidebarProvider>
		),
		api,
		ready: `Current agent · ${SPACED_NAME} 1`,
	},
	{
		file: 'keyboard-shortcuts-dialog.tsx',
		render: () => <KeyboardShortcutsDialog open onOpenChange={() => {}} isPlatformAdmin />,
		ready: 'Go to Admin',
	},
	{
		file: 'nav-user.tsx',
		state: 'menu',
		render: () => (
			<InSidebar>
				<NavUser user={user} isPlatformAdmin={false} />
			</InSidebar>
		),
		act: openUserMenu,
		ready: 'Account settings',
	},
	{
		file: 'nav-user.tsx',
		state: 'delete failed',
		render: () => (
			<InSidebar>
				<NavUser user={user} isPlatformAdmin={false} />
			</InSidebar>
		),
		api: [[/^POST .*\/delete-user/, { message: LONG_SENTENCE }, 400]],
		act: async () => {
			await openUserMenu()
			await page.getByRole('menuitem', { name: 'Delete account' }).click()
			await page.getByRole('button', { name: 'Delete account' }).click()
		},
		ready: { selector: '[role="dialog"] [role="alert"]' },
	},
	{
		file: 'org-switcher.tsx',
		state: 'menu',
		render: () => (
			<InSidebar>
				<OrgSwitcher />
			</InSidebar>
		),
		api,
		act: async () => {
			await page.getByRole('button', { name: /Organization/ }).click()
		},
		ready: `${LONG_NAME}10`,
	},
	{
		file: 'org-switcher.tsx',
		state: 'create dialog',
		render: () => (
			<InSidebar>
				<OrgSwitcher />
			</InSidebar>
		),
		api,
		act: async () => {
			await page.getByRole('button', { name: /Organization/ }).click()
			await page.getByRole('menuitem', { name: 'Create organization' }).click()
			await userEvent.fill(page.getByRole('textbox', { name: 'Name' }), LONG_WORD.slice(0, 80))
		},
		ready: LONG_WORD.slice(0, 80),
	},
	{
		file: 'member-menu.tsx',
		state: 'menu',
		render: () => inPage(member),
		act: openMemberMenu,
		ready: 'Make manager',
	},
	{
		file: 'member-menu.tsx',
		state: 'remove dialog',
		render: () => inPage(member),
		act: async () => {
			await openMemberMenu()
			await page.getByRole('menuitem', { name: 'Remove' }).click()
		},
		ready: `Remove ${LONG_NAME}?`,
	},
	{
		file: 'confirm-button.tsx',
		render: () =>
			inPage(
				<ConfirmButton
					label="Delete"
					title={`Delete ${LONG_NAME}?`}
					description={`Requests to ${LONG_URL} will stop. This cannot be undone.`}
					onConfirm={() => {}}
				/>,
			),
		act: async () => {
			await page.getByRole('button', { name: 'Delete' }).click()
		},
		ready: LONG_URL,
	},
	{
		file: 'linked-accounts.tsx',
		state: 'link failed',
		render: () => inPage(<LinkedAccounts githubConfigured appleConfigured />),
		api: [
			[/^GET .*\/list-accounts/, accounts.slice(0, 1)],
			[/^POST .*\/link-social/, { message: LONG_SENTENCE }, 400],
		],
		act: async () => {
			await page.getByRole('button', { name: 'Link Apple' }).click()
		},
		ready: LONG_URL,
	},
	{
		file: 'linked-accounts.tsx',
		state: 'all linked',
		render: () => inPage(<LinkedAccounts githubConfigured appleConfigured />),
		api: [[/^GET .*\/list-accounts/, accounts]],
		ready: 'Email and password',
	},
	{
		file: 'push-notifications.tsx',
		render: () => inPage(<PushNotificationsCard />),
		api: [[/^GET .*\/api\/v1\/push/, { publicKey: 'BPublicKey', subscriptions: [] }]],
		ready: 'Enable push notifications',
	},
	{
		file: 'pinned-agents.tsx',
		render: () => {
			localStorage.setItem('hare:pinned-agents:v1:o', JSON.stringify(['a0', 'a1']))
			return (
				<InSidebar>
					<PinnedAgents orgId="o" />
				</InSidebar>
			)
		},
		api,
		ready: `${LONG_NAME}0`,
	},
]
