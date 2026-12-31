// Every component is measured by default: a new file fails here until it has a fixture or a reason.
import { expect, test } from 'vitest'
import { EXCLUDED } from './exclusions'
import { type Fixture, fixtureId } from './fixture'
import { KNOWN_FAILURES } from './known-failures'

const components = Object.keys(import.meta.glob('../../src/components/**/*.tsx')).map((path) =>
	path.replace('../../src/components/', ''),
)
const modules = import.meta.glob<{ fixtures: Fixture[] }>('./fixtures/*.tsx', { eager: true })
const fixtures = Object.values(modules).flatMap((module) => module.fixtures)
const covered = new Set(fixtures.map((fixture) => fixture.file))

test('every component has a fixture or a commented exclusion', () => {
	expect(components.filter((file) => !covered.has(file) && !(file in EXCLUDED))).toEqual([])
})

test('fixtures, exclusions and known failures name things that exist, once', () => {
	const ids = fixtures.map(fixtureId)
	expect([...covered, ...Object.keys(EXCLUDED)].filter((f) => !components.includes(f))).toEqual([])
	expect(Object.keys(EXCLUDED).filter((file) => covered.has(file))).toEqual([])
	expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([])
	expect(Object.keys(KNOWN_FAILURES).filter((id) => !ids.includes(id))).toEqual([])
})

test('every fixtures module has a suite that runs it', () => {
	const suites = Object.keys(import.meta.glob('./*.test.tsx'))
	const missing = Object.keys(modules)
		.map((path) => path.replace('./fixtures/', './').replace('.tsx', '.test.tsx'))
		.filter((suite) => !suites.includes(suite))
	expect(missing).toEqual([])
})
