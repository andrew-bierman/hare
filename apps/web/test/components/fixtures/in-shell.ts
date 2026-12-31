// The containers the app renders pages in. Not a `.tsx`, so the coverage test does not take it for fixtures.
import { type CSSProperties, createElement, type ReactNode } from 'react'
import { Sidebar, SidebarInset, SidebarProvider } from '@/components/ui/sidebar'

const SHELL_STYLE = {
	'--sidebar-width': 'calc(var(--spacing) * 72)',
	'--header-height': 'calc(var(--spacing) * 12)',
} as CSSProperties

/** A page beside the app shell's (empty) sidebar, so tablet widths leave it the room the app does. */
export function inShell(children: ReactNode, className?: string) {
	return createElement(
		'div',
		{ className: '-m-4' },
		createElement(
			SidebarProvider,
			{ style: SHELL_STYLE },
			createElement(Sidebar, { variant: 'inset', collapsible: 'icon' }),
			createElement(
				SidebarInset,
				null,
				className ? createElement('div', { className }, children) : children,
			),
		),
	)
}

/** A route's own padding, inside the shell. */
export const inPage = (children: ReactNode) =>
	inShell(children, 'flex flex-1 flex-col gap-6 p-4 lg:p-6')
