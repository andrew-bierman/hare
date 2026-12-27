// The notifications section of the settings page: the effective state, the user's devices, and
// the controls that change them. Rendered client-side only, because the browser's permission and
// install state do not exist on the server.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ClientOnly } from '@tanstack/react-router'
import { useState } from 'react'
import { toast } from 'sonner'
import { Skeleton } from '@/components/ui/skeleton'
import {
	detectPushEnvironment,
	enablePushOnThisDevice,
	getBrowserPushEndpoint,
	getPushStatus,
	pushBrowserEndpointQueryKey,
	pushStatusQueryKey,
	sendTestPush,
	setPushPreference,
	unsubscribeFromPush,
} from '@/lib/push'
import { resolvePushOnboardingState } from '@/lib/push-onboarding'
import { PushNotificationsPanel, type PushDeviceRow } from '@/components/push-notifications-panel'

export function PushNotificationsSection() {
	const queryClient = useQueryClient()
	const [busy, setBusy] = useState(false)
	const status = useQuery({ queryKey: pushStatusQueryKey, queryFn: getPushStatus })
	const publicKey = status.data?.publicKey ?? null
	const browserEndpoint = useQuery({
		queryKey: pushBrowserEndpointQueryKey,
		queryFn: getBrowserPushEndpoint,
		enabled: Boolean(publicKey),
	})

	const currentEndpoint = browserEndpoint.data
	const devices: PushDeviceRow[] = (status.data?.subscriptions ?? []).map((subscription) => ({
		endpoint: subscription.endpoint,
		enabled: subscription.enabled,
		preview: subscription.preview,
		current: subscription.endpoint === currentEndpoint,
	}))
	const state = resolvePushOnboardingState(
		detectPushEnvironment({
			configured: Boolean(publicKey),
			subscribed: devices.some((device) => device.current),
		}),
	)

	const invalidate = async () => {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: pushStatusQueryKey }),
			queryClient.invalidateQueries({ queryKey: pushBrowserEndpointQueryKey }),
		])
	}

	const enable = async () => {
		if (!publicKey) return
		setBusy(true)
		try {
			await enablePushOnThisDevice(publicKey)
			await invalidate()
			toast.success('Push notifications are on for this device.')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not enable push notifications.')
		} finally {
			setBusy(false)
		}
	}

	const removeDevice = async (endpoint: string) => {
		setBusy(true)
		try {
			await unsubscribeFromPush(endpoint)
			await invalidate()
			toast.success('Removed this device.')
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not remove this device.')
		} finally {
			setBusy(false)
		}
	}

	const sendTest = async () => {
		setBusy(true)
		try {
			const result = await sendTestPush()
			await invalidate()
			toast.success(
				`Sent a test notification to ${result.delivered} of ${result.targeted} device(s).`,
			)
		} catch (error) {
			toast.error(error instanceof Error ? error.message : 'Could not send a test notification.')
		} finally {
			setBusy(false)
		}
	}

	const toggle = useMutation({
		mutationFn: (input: { endpoint: string; enabled?: boolean; preview?: boolean }) =>
			setPushPreference(input),
		onSuccess: async () => {
			await queryClient.invalidateQueries({ queryKey: pushStatusQueryKey })
		},
		onError: (error) => toast.error(error.message),
	})

	const panel = (
		<PushNotificationsPanel
			state={state}
			devices={devices}
			testPush={status.data?.testPush ?? null}
			busy={busy || toggle.isPending}
			onEnable={() => {
				void enable()
			}}
			onSendTest={() => {
				void sendTest()
			}}
			onRemove={(endpoint) => {
				void removeDevice(endpoint)
			}}
			onToggle={(input) => toggle.mutate(input)}
		/>
	)

	return <ClientOnly fallback={<Skeleton className="h-40 w-full" />}>{panel}</ClientOnly>
}
