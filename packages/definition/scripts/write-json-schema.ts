// Regenerates the committed JSON Schemas native clients consume. A test fails when they are stale.
import { PUBLISHED_SCHEMAS } from '../src/json-schema'

for (const [name, build] of Object.entries(PUBLISHED_SCHEMAS)) {
	await Bun.write(
		new URL(`../schema/${name}`, import.meta.url),
		`${JSON.stringify(build(), null, '\t')}\n`,
	)
}
