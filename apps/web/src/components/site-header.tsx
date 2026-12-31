// Sidebar trigger, title, and at most one action beside it; the rest goes in a menu.
import type * as React from 'react'
import { SidebarTrigger } from '@/components/ui/sidebar'

export function SiteHeader({
	title,
	leading,
	children,
}: {
	title: React.ReactNode
	leading?: React.ReactNode
	children?: React.ReactNode
}) {
	return (
		<header className="flex h-(--header-height) shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)">
			<div className="flex w-full min-w-0 items-center gap-2 px-3 md:px-4">
				<SidebarTrigger className="touch-target -ml-1 shrink-0" />
				{leading}
				<h1
					className="min-w-0 truncate text-base font-medium"
					title={typeof title === 'string' ? title : undefined}
				>
					{title}
				</h1>
				<div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>
			</div>
		</header>
	)
}
