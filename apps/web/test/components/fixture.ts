import type { ReactNode } from 'react'

/** One answer from the fake `/api`: a JSON body, or a function of the request. */
export type ApiRoute = [pattern: RegExp, body: unknown, status?: number]

export interface Fixture {
	/** The component file, relative to `src/components`. */
	file: string
	/** Tells apart two fixtures of one file. */
	state?: string
	render: () => ReactNode
	/** Text or a selector that proves the hostile content is on screen, not a spinner or nothing. */
	ready: string | { selector: string }
	/** `/api` responses, matched against `METHOD /path?query`. Anything else is a 404. */
	api?: ApiRoute[]
	/** Opens the menu, tab or dialog to measure, after the first render. */
	act?: () => Promise<void>
}

export function fixtureId(fixture: Fixture): string {
	return fixture.state ? `${fixture.file} (${fixture.state})` : fixture.file
}
