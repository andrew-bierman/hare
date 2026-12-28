import type { QueryClient } from '@tanstack/react-query'
import { createRootRouteWithContext, HeadContent, Outlet, Scripts } from '@tanstack/react-router'
import { ThemeProvider } from 'next-themes'
import type { ReactNode } from 'react'
import { Toaster } from '@/components/ui/sonner'
import { VoiceCallProvider } from '@/components/voice-call'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppVersionCheck } from '@/lib/app-version-client'
import { usePwaRegistration } from '@/lib/pwa'
import appCss from '../styles.css?url'

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
	head: () => ({
		meta: [
			{ charSet: 'utf-8' },
			{ name: 'viewport', content: 'width=device-width, initial-scale=1' },
			{ name: 'theme-color', content: '#ffffff' },
			{ name: 'mobile-web-app-capable', content: 'yes' },
			{ name: 'apple-mobile-web-app-capable', content: 'yes' },
			{ name: 'apple-mobile-web-app-status-bar-style', content: 'default' },
			{ name: 'apple-mobile-web-app-title', content: 'Hare' },
			{ title: 'Hare' },
		],
		links: [
			{ rel: 'stylesheet', href: appCss },
			{ rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
			{ rel: 'icon', href: '/favicon.ico', sizes: '32x32' },
			{ rel: 'manifest', href: '/manifest.webmanifest' },
			{ rel: 'apple-touch-icon', href: '/icons/apple-touch-icon.png', sizes: '180x180' },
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
	// The query client provider comes from setupRouterSsrQueryIntegration (src/router.tsx).
	usePwaRegistration()
	return (
		<>
			<AppVersionWatcher />
			{/* One provider for the whole app, so a call survives moving between pages. */}
			<VoiceCallProvider>
				<Outlet />
			</VoiceCallProvider>
		</>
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
