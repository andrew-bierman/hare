// The platform admin's view of sign-in by emailed link, and its switch.
import { z } from 'zod'
import { defineOperation, OperationError, type OperationDeps } from './operation'

const EmptyInput = z.void().or(z.undefined())

export const EmailSignInSettingsOutput = z.object({
	/** Whether a sign-in link can be asked for right now. */
	enabled: z.boolean(),
	/** The admin switch; on unless it was turned off. */
	switchOn: z.boolean(),
	/** Whether this deployment can send mail and has not disabled email sign-in. */
	available: z.boolean(),
	/** Whether the switch can be saved here. */
	canSwitch: z.boolean(),
	linkMinutes: z.number().int().positive(),
})
export type EmailSignInSettings = z.infer<typeof EmailSignInSettingsOutput>

export const SetEmailSignInBody = z.object({ enabled: z.boolean() })

const UNAVAILABLE: EmailSignInSettings = {
	enabled: false,
	switchOn: true,
	available: false,
	canSwitch: false,
	linkMinutes: 10,
}

export const readEmailSignInSettings = (deps: Pick<OperationDeps, 'emailSignIn'>) =>
	deps.emailSignIn ? deps.emailSignIn.status() : Promise.resolve(UNAVAILABLE)

export const getEmailSignInSettingsOp = defineOperation({
	name: 'getEmailSignInSettings',
	summary: 'Get whether people can sign in with an emailed link (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: false,
	http: { method: 'GET', path: '/admin/email-sign-in' },
	input: EmptyInput,
	output: EmailSignInSettingsOutput,
	run: (ctx) => readEmailSignInSettings(ctx),
})

export const setEmailSignInOp = defineOperation({
	name: 'setEmailSignIn',
	summary: 'Turn sign-in with an emailed link on or off (platform admin)',
	permission: { kind: 'platformAdmin' },
	mutates: true,
	http: { method: 'PATCH', path: '/admin/email-sign-in' },
	input: SetEmailSignInBody,
	output: EmailSignInSettingsOutput,
	run: async (ctx, input) => {
		const current = await readEmailSignInSettings(ctx)
		if (!ctx.emailSignIn || !current.canSwitch)
			throw new OperationError('BAD_REQUEST', 'This server cannot save the email sign-in switch.')
		await ctx.emailSignIn.setSwitch(input.enabled)
		return { ...current, switchOn: input.enabled, enabled: current.available && input.enabled }
	},
})
