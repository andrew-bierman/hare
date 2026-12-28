import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BellIcon, BellOffIcon } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Switch } from '@/components/ui/switch'
import {
	getBrowserPushEndpoint,
	getPushStatus,
	isBrowserPushSupported,
	registerPushWorker,
	setPushPreference,
	subscribeToPush,
	unsubscribeFromPush,
} from '@/lib/push'

const pushQueryKey = ['push'] as const
const pushBrowserEndpointKey = ['push', 'browser-endpoint'] as const
const noopSubscribe = () => () => {}

function useBrowserPushSupported(): boolean {
	return useSyncExternalStore(noopSubscribe, isBrowserPushSupported, () => false)
}

export function PushNotificationsCard() {
	const queryClient = useQueryClient()
	const pushSupported = useBrowserPushSupported()
	const [busy, setBusy] = useState(false)
	const status = useQuery({ queryKey: pushQueryKey, queryFn: getPushStatus })
	const publicKey = status.data?.publicKey ?? null
	const browserEndpoint = useQuery({
		queryKey: pushBrowserEndpointKey,
		queryFn: getBrowserPushEndpoint,
		enabled: Boolean(publicKey),
	})

	const subscription = browserEndpoint.data
		? status.data?.subscriptions.find((s) => s.endpoint === browserEndpoint.data)
		: undefined
	const enabled = subscription?.enabled ?? false
	const preview = subscription?.preview ?? false

	const invalidatePush = async () => {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: pushQueryKey }),
			queryClient.invalidateQueries({ queryKey: pushBrowserEndpointKey }),
		])
	}

	const enable = async () => {
		if (!publicKey) return
		setBusy(true)
		try {
			const permission = await Notification.requestPermission()
			if (permission !== 'granted') {
				toast.error('Notification permission was not granted.')
				return
			}
			const registration = await registerPushWorker()
			await subscribeToPush({ registration, publicKey })
			await invalidatePush()
			toast.success('Push notifications enabled on this device.')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not enable push notifications.')
		} finally {
			setBusy(false)
		}
	}

	const removeDevice = async () => {
		if (!subscription) return
		setBusy(true)
		try {
			await unsubscribeFromPush(subscription.endpoint)
			await invalidatePush()
			toast.success('Removed push notifications on this device.')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not disable push notifications.')
		} finally {
			setBusy(false)
		}
	}

	const togglePreference = useMutation({
		mutationFn: (input: { endpoint?: string; enabled?: boolean; preview?: boolean }) =>
			setPushPreference(input),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: pushQueryKey })
		},
		onError: (error) => toast.error(error.message),
	})

	if (status.isPending || !publicKey || browserEndpoint.isPending) return null

	return (
		<Card>
			<CardHeader>
				<CardTitle>Push notifications</CardTitle>
				<CardDescription>
					Get notified when an agent finishes a background turn while no tab is connected.
					Notifications never include message content unless you turn on previews.
				</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				{!pushSupported ? (
					<p className="text-sm text-muted-foreground">
						Push notifications are not supported in this browser.
					</p>
				) : !subscription ? (
					<div>
						<Button
							disabled={busy}
							onClick={() => {
								void enable()
							}}
						>
							<BellIcon /> Enable push notifications
						</Button>
					</div>
				) : (
					<>
						<div className="flex items-center justify-between gap-4">
							<span className="text-sm">Notifications on this device</span>
							<Switch
								checked={enabled}
								disabled={busy || togglePreference.isPending}
								onCheckedChange={(checked) => {
									togglePreference.mutate({ endpoint: subscription.endpoint, enabled: checked })
								}}
								aria-label="Enable push notifications on this device"
							/>
						</div>
						<div className="flex items-center justify-between gap-4">
							<span className="text-sm">Include a short preview of the message</span>
							<Switch
								checked={preview}
								disabled={!enabled || busy || togglePreference.isPending}
								onCheckedChange={(checked) => {
									togglePreference.mutate({ endpoint: subscription.endpoint, preview: checked })
								}}
								aria-label="Include message previews in notifications"
							/>
						</div>
						<div>
							<Button
								variant="outline"
								disabled={busy || togglePreference.isPending}
								onClick={() => {
									void removeDevice()
								}}
							>
								<BellOffIcon /> Remove this device
							</Button>
						</div>
					</>
				)}
			</CardContent>
		</Card>
	)
}
