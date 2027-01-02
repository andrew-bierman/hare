// Deleting an account ends Hare's grant at GitHub, so the app leaves the person's authorized apps.
import { afterEach, expect, it, vi } from 'vitest'
import { revokeGithubGrant } from '../src/lib/github-grant'

const env = { GITHUB_CLIENT_ID: 'client-1', GITHUB_CLIENT_SECRET: 'secret-1' }

afterEach(() => vi.unstubAllGlobals())

const answering = (status: number) => {
	const fetched = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status }))
	vi.stubGlobal('fetch', fetched)
	return fetched
}

it('deletes the grant as the OAuth app', async () => {
	const fetched = answering(204)
	await revokeGithubGrant(env, 'gho_token')
	const [url, init] = fetched.mock.calls[0]!
	expect(url).toBe('https://api.github.com/applications/client-1/grant')
	expect(init.method).toBe('DELETE')
	expect(new Headers(init.headers).get('authorization')).toBe(`Basic ${btoa('client-1:secret-1')}`)
	expect(JSON.parse(String(init.body))).toEqual({ access_token: 'gho_token' })
})

it.each([404, 422])('takes %i for a grant that is gone already', async (status) => {
	answering(status)
	await expect(revokeGithubGrant(env, 'gho_token')).resolves.toBeUndefined()
})

it('throws when GitHub did not do it, without the token in the message', async () => {
	answering(500)
	await expect(revokeGithubGrant(env, 'gho_token')).rejects.toThrow(/^GitHub answered 500$/)
})

it('asks nothing when GitHub sign-in is not set up', async () => {
	const fetched = answering(204)
	await revokeGithubGrant({}, 'gho_token')
	expect(fetched).not.toHaveBeenCalled()
})
