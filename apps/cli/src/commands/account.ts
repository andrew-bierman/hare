import { integerFlag, parseFlags } from '../args'
import { type Command, resolveServer, withApi } from '../context'
import { usageError } from '../errors'
import { revokeRefreshToken, signIn } from '../oauth'
import { printable, printJson } from '../output'
import type { HareApi } from '../session'

interface Me {
	user: { name: string; email: string }
	orgs: Array<{ id: string; name: string; role: string }>
}

const describe = (me: Me, origin: string) => {
	const orgs = me.orgs.map((org) => `${org.name} (${org.role})`).join(', ')
	return `${me.user.name} <${me.user.email}>\n${orgs || 'No organization'}\n${origin}`
}

const readMe = (api: HareApi) => api.call<Me>('getMe')

export const login: Command = {
	summary: 'Sign in through your browser',
	usage: `hare login [--server URL] [--read-only] [--admin] [--no-browser] [--port N]

  --read-only    Ask only to read. Changes and agent runs are then refused.
  --admin        Also ask for platform administration (platform admins only).
  --no-browser   Print the link without opening it.
  --port N       Port for the browser to come back to, to forward over SSH.

The sign-in is limited to the organization you pick on the consent page. You can revoke it under
Connected apps.`,
	run: async (ctx, argv) => {
		const { values } = parseFlags(argv, {
			'read-only': { type: 'boolean' },
			admin: { type: 'boolean' },
			browser: { type: 'boolean' },
			port: { type: 'string', default: '0' },
		})
		if (values['read-only'] && values.admin) {
			throw usageError('Pass either --read-only or --admin.')
		}
		const origin = await resolveServer(ctx, values.server)
		await signIn({
			io: ctx.io,
			store: ctx.store,
			origin,
			scopes: [
				'hare:read',
				...(values['read-only'] ? [] : ['hare:write']),
				...(values.admin ? ['hare:admin'] : []),
				'offline_access',
			],
			openBrowser: values.browser !== false,
			port: integerFlag({ flag: 'port', value: values.port, min: 0, max: 65_535 }),
		})
		const me = await withApi(ctx, origin, readMe)
		if (values.json) return printJson(ctx.io, { ...me, server: origin })
		ctx.io.note('Signed in.')
		ctx.io.out(printable(ctx.io, describe(me, origin)))
	},
}

export const logout: Command = {
	summary: 'Sign out of this machine',
	usage: 'hare logout [--server URL]',
	run: async (ctx, argv) => {
		const { values } = parseFlags(argv, {})
		const origin = await resolveServer(ctx, values.server)
		const { client, tokens } = await ctx.store.server(origin)
		if (!tokens) return ctx.io.note(`You are not signed in to ${origin}.`)
		const revoked =
			client && tokens.refresh_token
				? await revokeRefreshToken({
						origin,
						clientId: client.client_id,
						refreshToken: tokens.refresh_token,
					})
				: false
		await ctx.store.update(origin, { tokens: undefined })
		ctx.io.note(`Signed out of ${origin}.`)
		if (!revoked) {
			ctx.io.note(`The server did not confirm it. Revoke "Hare CLI" at ${origin}/connected-apps.`)
		}
	},
}

export const whoami: Command = {
	summary: 'Show who is signed in, and where',
	usage: 'hare whoami [--json]',
	run: async (ctx, argv) => {
		const { values } = parseFlags(argv, {})
		await withApi(ctx, values.server, async (api) => {
			const me = await readMe(api)
			if (values.json) return printJson(ctx.io, { ...me, server: api.origin })
			ctx.io.out(printable(ctx.io, describe(me, api.origin)))
		})
	},
}
