import { createIsomorphicFn } from '@tanstack/react-start'
import { getCookie } from '@tanstack/react-start/server'

const SIDEBAR_COOKIE_NAME = 'sidebar_state'

function parseSidebarCookie(value: string | undefined): boolean {
	return value !== 'false'
}

/** Reads the persisted sidebar open/collapsed state on both server and client. No cookie means open. */
export const getSidebarOpen = createIsomorphicFn()
	.server(() => parseSidebarCookie(getCookie(SIDEBAR_COOKIE_NAME)))
	.client(() => {
		const match = document.cookie
			.split('; ')
			.find((entry) => entry.startsWith(`${SIDEBAR_COOKIE_NAME}=`))
		return parseSidebarCookie(match?.slice(SIDEBAR_COOKIE_NAME.length + 1))
	})
