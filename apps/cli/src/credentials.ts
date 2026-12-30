import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { StoredOAuthClientInformation, StoredOAuthTokens } from '@modelcontextprotocol/client'
import { CliError } from './errors'

/** What one Hare server gave this machine. */
export interface ServerCredentials {
	client?: StoredOAuthClientInformation
	tokens?: StoredOAuthTokens
}

interface CredentialsFile {
	/** The server signed in to last, used when a command names none. */
	current?: string
	servers: Record<string, ServerCredentials>
}

export function configDir(env: Record<string, string | undefined>) {
	if (env.HARE_CONFIG_DIR) return env.HARE_CONFIG_DIR
	return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'hare')
}

/** Tokens on disk, readable by their owner only. */
export class CredentialStore {
	readonly path: string
	readonly #dir: string

	constructor(dir: string) {
		this.#dir = dir
		this.path = join(dir, 'credentials.json')
	}

	async read(): Promise<CredentialsFile> {
		let text: string
		try {
			text = await readFile(this.path, 'utf8')
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { servers: {} }
			throw error
		}
		try {
			const file = JSON.parse(text) as Partial<CredentialsFile> | null
			return { ...file, servers: file?.servers ?? {} }
		} catch {
			throw new CliError(`${this.path} is not valid JSON.`, {
				hint: 'Delete it and run `hare login`.',
			})
		}
	}

	async server(origin: string): Promise<ServerCredentials> {
		return (await this.read()).servers[origin] ?? {}
	}

	/** Merges into one server's entry; an undefined field is removed. */
	async update(origin: string, change: ServerCredentials, options: { makeCurrent?: boolean } = {}) {
		const file = await this.read()
		file.servers[origin] = { ...file.servers[origin], ...change }
		if (options.makeCurrent) file.current = origin
		await this.#write(file)
	}

	async #write(file: CredentialsFile) {
		await mkdir(this.#dir, { recursive: true, mode: 0o700 })
		// Written aside and renamed, so a command running at the same time never reads half a file.
		const draft = `${this.path}.${process.pid}.${crypto.randomUUID()}`
		try {
			await writeFile(draft, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
			await chmod(draft, 0o600)
			await rename(draft, this.path)
		} finally {
			await rm(draft, { force: true })
		}
	}
}
