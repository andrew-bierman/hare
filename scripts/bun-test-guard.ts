/**
 * Preloaded by `bun test` (see bunfig.toml). Hare's tests run on Vitest inside
 * the Workers runtime, so Bun's built-in runner would run them in the wrong
 * environment. Stop early and point at the right command.
 */
console.error(
	[
		'',
		'✋ `bun test` runs Bun’s built-in test runner. Hare uses Vitest.',
		'',
		'   bun run test            # all unit and integration tests (Vitest)',
		'   bun run test <path>     # a subset',
		'   bun run test:e2e        # Playwright E2E',
		'',
	].join('\n'),
)
process.exit(1)
