import { defineConfig } from 'vitest/config'

// The CLI runs on a person's machine, so its tests run in Node rather than workerd.
export default defineConfig({
	test: { name: 'hare-cli', include: ['test/**/*.test.ts'], environment: 'node' },
})
