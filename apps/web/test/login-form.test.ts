import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LoginForm, type LoginFormProps } from '../src/components/login-form'
import type { authClient } from '../src/lib/auth-client'
import { signInWithSocial, socialSignInOptions } from '../src/lib/social-sign-in'

vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => vi.fn(),
}))

vi.mock('@tanstack/react-query', () => ({
	useQueryClient: () => ({ clear: vi.fn() }),
}))

vi.mock('@/lib/auth-client', () => ({
	authClient: {
		signIn: { social: vi.fn(), email: vi.fn() },
		signUp: { email: vi.fn() },
	},
}))

const render = (props: Partial<LoginFormProps> = {}) =>
	renderToStaticMarkup(createElement(LoginForm, props))

describe('LoginForm social sign-in', () => {
	it('hides Continue with Apple when appleConfigured is false', () => {
		const html = render({ appleConfigured: false })
		expect(html).toContain('Continue with GitHub')
		expect(html).not.toContain('Continue with Apple')
	})

	it('hides Continue with Apple by default', () => {
		const html = render()
		expect(html).toContain('Continue with GitHub')
		expect(html).not.toContain('Continue with Apple')
	})

	it('shows Continue with Apple when appleConfigured is true', () => {
		const html = render({ appleConfigured: true })
		expect(html).toContain('Continue with Apple')
		expect(html).toMatch(/<button[^>]*type="button"[^>]*>.*Continue with Apple/s)
	})

	it('shows the social separator only when a configured provider is offered', () => {
		const withApple = render({
			appleConfigured: true,
			githubConfigured: false,
			emailPasswordEnabled: true,
		})
		expect(withApple).toContain('Or continue with')
		expect(withApple).toContain('Continue with Apple')
		expect(withApple).not.toContain('Continue with GitHub')

		const withoutSocial = render({
			appleConfigured: false,
			githubConfigured: false,
			emailPasswordEnabled: true,
		})
		expect(withoutSocial).not.toContain('Or continue with')
	})
})

describe('social sign-in click behavior', () => {
	it('sends Apple social sign-in to the right callback URLs', async () => {
		const social = vi.fn(async () => {})
		const client = { signIn: { social } } as unknown as Pick<typeof authClient, 'signIn'>

		await signInWithSocial('apple', client)

		expect(social).toHaveBeenCalledTimes(1)
		expect(social).toHaveBeenCalledWith({
			provider: 'apple',
			callbackURL: '/',
			errorCallbackURL: '/sign-in',
		})
	})

	it('builds matching options for GitHub without Apple', () => {
		expect(socialSignInOptions('github')).toEqual({
			provider: 'github',
			callbackURL: '/',
			errorCallbackURL: '/sign-in',
		})
		expect(socialSignInOptions('apple')).toEqual({
			provider: 'apple',
			callbackURL: '/',
			errorCallbackURL: '/sign-in',
		})
	})
})
