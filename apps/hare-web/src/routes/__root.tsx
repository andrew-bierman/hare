import { type QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router'
import { ThemeProvider } from 'next-themes'
import type { ReactNode } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { VoiceCallProvider } from '@/components/voice-call'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppVersionCheck } from '@/lib/app-version-client'
import appCss from '../styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
	head: () => ({
		meta: [
			{ charSet: 'utf-8' },
			{ name: 'viewport', content: 'width=device-width, initial-scale=1' },
			{ title: 'Hare' },
		],
		links: [
			{ rel: 'stylesheet', href: appCss },
			{ rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
			{ rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
		],
	}),
	shellComponent: RootDocument,
	component: RootComponent,
})

function AppVersionWatcher() {
	useAppVersionCheck()
	return null
}

function RootComponent() {
	const { queryClient } = Route.useRouteContext()
	return (
		<QueryClientProvider client={queryClient}>
			<AppVersionWatcher />
			{/* One provider for the whole app, so a call survives moving between pages. */}
			<VoiceCallProvider>
				<Outlet />
			</VoiceCallProvider>
		</QueryClientProvider>
	)
}

function RootDocument({ children }: { children: ReactNode }) {
	return (
		// next-themes sets the theme class before hydration.
		<html lang="en" suppressHydrationWarning>
			<head>
				<HeadContent />
			</head>
			<body>
				<ThemeProvider
					attribute="class"
					defaultTheme="system"
					enableSystem
					disableTransitionOnChange
				>
					<TooltipProvider>
						{children}
						<Toaster />
					</TooltipProvider>
				</ThemeProvider>
				<Scripts />
			</body>
		</html>
	)
}
