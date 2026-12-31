// Verifies destructive actions wait for confirmation before calling their mutation, wrap at 320px, and keep errors visible.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	RouterProvider,
} from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { ConfirmButton, ConfirmDialog } from '@/components/confirm-button'
import { LinkedAccounts } from '@/components/linked-accounts'
import { TooltipProvider } from '@/components/ui/tooltip'
import { AdminOrganizationsCard } from '@/routes/_app/admin'
import { ConnectedAppsConsole } from '@/routes/_app/connected-apps'
import { detectOverflow } from '../../e2e/overflow-detector'
import { apiRequests, fakeApi } from './fake-api'
import { ISO_DATE, LONG_EMAIL, LONG_NAME } from './hostile'

const DIALOG_VIEWPORTS = [
	{ width: 320, height: 740 },
	{ width: 375, height: 812 },
	{ width: 768, height: 1024 },
] as const

async function settle() {
	await document.fonts.ready
	await new Promise<void>((resolve) => {
		requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
	})
}

async function expectNoDialogOverflow() {
	for (const { width, height } of DIALOG_VIEWPORTS) {
		await page.viewport(width, height)
		await settle()
		expect(detectOverflow({ strict: true }).issues, `overflow at ${width}x${height}`).toEqual([])
	}
}

let root: Root | undefined
let queryClient: QueryClient | undefined

async function mount(node: ReactNode) {
	queryClient = new QueryClient({
		defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
	})
	const router = createRouter({
		routeTree: createRootRoute({
			component: () => <div className="min-w-0 p-4">{node}</div>,
			notFoundComponent: () => null,
		}),
		history: createMemoryHistory({ initialEntries: ['/'] }),
	})
	await router.load()
	const host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
	root.render(
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>
				<RouterProvider router={router} />
			</TooltipProvider>
		</QueryClientProvider>,
	)
}

afterEach(() => {
	root?.unmount()
	root = undefined
	queryClient?.clear()
	queryClient = undefined
	document.body.replaceChildren()
	document.body.removeAttribute('style')
	document.body.removeAttribute('data-scroll-locked')
	localStorage.clear()
	sessionStorage.clear()
	fakeApi([])
})

describe('destructive confirmation dialogs', () => {
	test('ConfirmButton does not call onConfirm until confirmed and wraps long names at 320px', async () => {
		const onConfirm = vi.fn()
		await mount(
			<ConfirmButton
				label="Revoke"
				variant="outline"
				size="sm"
				title={`Revoke invite for ${LONG_EMAIL}?`}
				description={`The invitation for ${LONG_NAME} stops working right away.`}
				onConfirm={onConfirm}
			/>,
		)

		await page.getByRole('button', { name: 'Revoke' }).click()
		const dialog = page.getByRole('dialog')
		await expect.element(dialog).toBeVisible()
		expect(onConfirm).not.toHaveBeenCalled()

		await expectNoDialogOverflow()

		await dialog.getByRole('button', { name: 'Cancel' }).click()
		expect(onConfirm).not.toHaveBeenCalled()

		await page.getByRole('button', { name: 'Revoke' }).click()
		await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()
		expect(onConfirm).toHaveBeenCalledTimes(1)
	})

	test('ConfirmDialog disables the confirm button while pending', async () => {
		const onConfirm = vi.fn()
		await mount(
			<ConfirmDialog
				open
				onOpenChange={() => undefined}
				label="Revoke"
				title="Revoke access?"
				description="Tokens stop working right away."
				pending
				onConfirm={onConfirm}
			/>,
		)

		const confirmButton = page.getByRole('dialog').getByRole('button', { name: 'Loading Revoke' })
		await expect.element(confirmButton).toBeDisabled()
		await expectNoDialogOverflow()
		expect(onConfirm).not.toHaveBeenCalled()
	})

	test('ConnectedAppsConsole waits for confirmation before revoking', async () => {
		const onRevoke = vi.fn()
		await mount(
			<ConnectedAppsConsole
				apps={[
					{
						consentId: 'c1',
						clientId: 'client-1',
						clientName: LONG_NAME,
						clientDisabled: false,
						organizationName: 'Acme',
						scopes: ['hare:read'],
						updatedAt: ISO_DATE,
					},
				]}
				searchQuery=""
				selectedScope={null}
				copiedClientId={null}
				revoking={false}
				onSearchQueryChange={() => undefined}
				onSelectedScopeChange={() => undefined}
				onCopyClientId={() => undefined}
				onRevoke={onRevoke}
			/>,
		)

		await page.getByRole('button', { name: 'Revoke' }).click()
		const dialog = page.getByRole('dialog')
		await expect.element(dialog).toBeVisible()
		await expect
			.element(dialog.getByRole('heading', { name: new RegExp(LONG_NAME) }))
			.toBeVisible()
		expect(onRevoke).not.toHaveBeenCalled()

		await expectNoDialogOverflow()

		await dialog.getByRole('button', { name: 'Cancel' }).click()
		expect(onRevoke).not.toHaveBeenCalled()

		await page.getByRole('button', { name: 'Revoke' }).click()
		await page.getByRole('dialog').getByRole('button', { name: 'Revoke' }).click()
		expect(onRevoke).toHaveBeenCalledWith('c1')
	})

	test('AdminOrganizationsCard waits for confirmation before suspending', async () => {
		const onToggleSuspend = vi.fn()
		await mount(
			<AdminOrganizationsCard
				orgs={
					{
						isPending: false,
						isError: false,
						data: [
							{
								id: 'org-1',
								name: 'Acme Corp',
								slug: 'acme',
								status: 'active',
								balanceMicroUsd: 0,
								dailyCapMicroUsd: null,
								markupBps: 12500,
								voiceEnabled: true,
								createdAt: ISO_DATE,
							},
						],
					} as unknown as Parameters<typeof AdminOrganizationsCard>[0]['orgs']
				}
				voicePending={false}
				suspendPending={false}
				onToggleVoice={() => undefined}
				onOpenGrant={() => undefined}
				onOpenCaps={() => undefined}
				onToggleSuspend={onToggleSuspend}
			/>,
		)

		await page.getByRole('button', { name: 'Suspend' }).click()
		const dialog = page.getByRole('dialog')
		await expect.element(dialog).toBeVisible()
		await expect
			.element(dialog.getByRole('heading', { name: 'Suspend Acme Corp?' }))
			.toBeVisible()
		expect(onToggleSuspend).not.toHaveBeenCalled()

		await expectNoDialogOverflow()

		await dialog.getByRole('button', { name: 'Cancel' }).click()
		expect(onToggleSuspend).not.toHaveBeenCalled()

		await page.getByRole('button', { name: 'Suspend' }).click()
		await page.getByRole('dialog').getByRole('button', { name: 'Suspend' }).click()
		expect(onToggleSuspend).toHaveBeenCalledWith('org-1', true)
	})

	test('LinkedAccounts waits for confirmation before unlinking and keeps errors visible', async () => {
		fakeApi([
			[
				/^GET .*\/list-accounts/,
				[
					{
						id: 'acc-1',
						providerId: 'github',
						accountId: 'g1',
						createdAt: ISO_DATE,
						updatedAt: ISO_DATE,
					},
					{
						id: 'acc-2',
						providerId: 'credential',
						accountId: 'c1',
						createdAt: ISO_DATE,
						updatedAt: ISO_DATE,
					},
				],
			],
			[/^POST .*\/unlink-account/, { message: 'Could not unlink right now.' }, 400],
		])
		const unlinkCalls = () => apiRequests().filter((line) => /^POST .*\/unlink-account/.test(line))

		await mount(<LinkedAccounts githubConfigured appleConfigured />)
		await expect.element(page.getByRole('button', { name: 'Unlink GitHub' })).toBeVisible()

		await page.getByRole('button', { name: 'Unlink GitHub' }).click()
		const dialog = page.getByRole('dialog')
		await expect.element(dialog).toBeVisible()
		await expect.element(dialog.getByRole('heading', { name: 'Unlink GitHub?' })).toBeVisible()
		expect(unlinkCalls()).toHaveLength(0)

		await expectNoDialogOverflow()

		await dialog.getByRole('button', { name: 'Cancel' }).click()
		expect(unlinkCalls()).toHaveLength(0)

		await page.getByRole('button', { name: 'Unlink GitHub' }).click()
		await page.getByRole('dialog').getByRole('button', { name: 'Unlink' }).click()
		await expect.element(page.getByText('Could not unlink right now.')).toBeVisible()
		expect(unlinkCalls()).toHaveLength(1)
	})
})
