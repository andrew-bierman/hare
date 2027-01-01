// The definition's mascot lists are generated from Moodbots; a new pin must be followed by `gen:mascots`.
import { PERSONA_EXPRESSIONS, PERSONA_MASCOTS } from '@hare/definition'
import { EXPRESSIONS, examples, STATES } from 'moodbots'
import { gallery } from 'moodbots/gallery'
import { expect, test } from 'vitest'

test('the persona catalog lists every shape and expression the pinned library has', () => {
	const sorted = (list: readonly string[]) => [...new Set(list)].sort()
	expect(sorted(PERSONA_MASCOTS)).toEqual(
		sorted([...examples, ...gallery].map((shape) => shape.id)),
	)
	expect(sorted(PERSONA_EXPRESSIONS)).toEqual(sorted([...STATES, ...EXPRESSIONS]))
})
