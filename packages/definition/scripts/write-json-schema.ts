// Regenerates the committed JSON Schemas native clients consume. A test fails when they are stale.
import { PUBLISHED_SCHEMAS } from '../src/json-schema'
import { settingsSpecExample } from '../src/settings-spec.example'

for (const [name, build] of Object.entries(PUBLISHED_SCHEMAS)) {
	await Bun.write(
		new URL(`../schema/${name}`, import.meta.url),
		`${JSON.stringify(build(), null, '\t')}\n`,
	)
}

// The settings spec for a fixed definition and catalog, which the SwiftUI app's tests render.
await Bun.write(
	new URL('../schema/settings-spec.example.json', import.meta.url),
	`${JSON.stringify(settingsSpecExample(), null, '\t')}\n`,
)
