import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({ useQueryClient: () => ({ clear: vi.fn() }) }))
vi.mock('@/lib/auth-client', () => ({
	authClient: {
		signIn: { social: vi.fn(), email: vi.fn() },
		signUp: { email: vi.fn() },
	},
}))

import { LoginForm } from '../src/components/login-form'

const render = (props: Parameters<typeof LoginForm>[0] = {}) =>
	renderToStaticMarkup(createElement(LoginForm, props))

describe('LoginForm Apple sign-in', () => {
	it('should hide Continue with Apple when Apple is not configured', () => {
		const html = render({ githubConfigured: true, appleConfigured: false })
		expect(html).toContain('Continue with GitHub')
		expect(html).not.toContain('Continue with Apple')
	})

	it('should hide Continue with Apple by default when the prop is omitted', () => {
		expect(render()).not.toContain('Continue with Apple')
	})

	it('should show Continue with Apple when configured', () => {
		const html = render({ githubConfigured: true, appleConfigured: true })
		expect(html).toContain('Continue with GitHub')
		expect(html).toContain('Continue with Apple')
	})

	it('should show Apple even when GitHub is not configured', () => {
		const html = render({ githubConfigured: false, appleConfigured: true })
		expect(html).toContain('Continue with Apple')
	})
})
