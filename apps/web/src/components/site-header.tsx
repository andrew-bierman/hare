// The dashboard example's SiteHeader: sidebar trigger, title, page actions.
import type * as React from 'react'
import { Separator } from '@/components/ui/separator'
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
			<div className="flex w-full min-w-0 items-center gap-1 px-4 lg:gap-2 lg:px-6">
				<SidebarTrigger className="-ml-1 shrink-0" />
				<Separator orientation="vertical" className="mx-2 data-[orientation=vertical]:h-4" />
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
