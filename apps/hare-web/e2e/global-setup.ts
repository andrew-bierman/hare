import { seedAll } from './seed'

// The server is up by now (webServer starts first) and idle, so seeding doesn't contend with it.
export default async function globalSetup() {
	await seedAll()
}
