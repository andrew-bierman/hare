#!/usr/bin/env bun
import { runCli } from './cli'
import { configDir, CredentialStore } from './credentials'
import { terminalIo } from './io'
import { connect } from './session'

const io = terminalIo()
// `hare ops | head` closes the pipe early, which is not an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
	if (error.code !== 'EPIPE') throw error
	process.exit(0)
})
process.exitCode = await runCli(
	{ io, store: new CredentialStore(configDir(io.env)), connect },
	process.argv.slice(2),
)
