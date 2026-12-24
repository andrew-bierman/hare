import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeftIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'

const SUPPORT_TOPICS = [
	{
		title: 'Signing in',
		description:
			'Use Continue with GitHub, Continue with Apple or email and password, depending on how your Hare instance is set up. The hosted service is invite-only while billing is being built, so a GitHub account must be on the allowlist until you receive an invite.',
	},
	{
		title: 'Invites and teams',
		description:
			'Open an invite link while signed in to your Hare account to join an organization. If a link says it is expired, revoked or already used, ask an organization Owner or Manager to send a new one.',
	},
	{
		title: 'Agents, chat and tools',
		description:
			'Each agent keeps its own versioned configuration. If a model, tool or MCP connection is not working, check the agent settings for that agent, confirm any required account connection is still authorized, and try a new chat message.',
	},
	{
		title: 'Usage, spend and billing',
		description:
			'Per-turn costs, daily agent and organization caps, and credit balance are shown in Usage and Admin. If a turn is blocked, check the spend caps and your organization balance.',
	},
	{
		title: 'Self-hosting',
		description:
			'Hare can run in your own Cloudflare account. Setup, required bindings and secrets are documented in the repository.',
	},
] as const

export const Route = createFileRoute('/support')({
	head: () => ({
		meta: [
			{ title: 'Support · Hare' },
			{
				name: 'description',
				content: 'Get help with Hare, report a problem or ask a privacy question.',
			},
		],
	}),
	component: SupportPage,
})

function SupportPage() {
	return (
		<div className="min-h-svh bg-background text-foreground">
			<header className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
				<Link to="/" className="text-lg font-semibold tracking-tight">
					Hare
				</Link>
				<nav aria-label="Site" className="flex items-center gap-4 text-sm">
					<Link to="/privacy" className="underline underline-offset-4 hover:text-foreground">
						Privacy
					</Link>
					<Button asChild size="sm" variant="outline">
						<Link to="/sign-in" search={{ error: undefined }}>
							Sign in
						</Link>
					</Button>
				</nav>
			</header>

			<Separator />

			<main className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-12 sm:px-6 sm:py-16">
				<div className="flex flex-col gap-2">
					<h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Support</h1>
					<p className="text-sm text-muted-foreground">
						Need help with Hare, found a bug or have a question about your data? Start here or reach
						us through GitHub.
					</p>
				</div>

				<Card>
					<CardHeader>
						<CardTitle>Contact us</CardTitle>
						<CardDescription>
							Open an issue and we will get back to you. Include the app you are using (web, iPhone,
							iPad or Mac), what you expected and what happened. Never post passwords, API keys,
							session cookies or private chat content in a public issue.
						</CardDescription>
					</CardHeader>
					<CardContent className="flex flex-wrap gap-3">
						<Button asChild>
							<a href="https://github.com/andrew-bierman/hare/issues" rel="noreferrer">
								Open a support issue on GitHub
							</a>
						</Button>
						<Button asChild variant="outline">
							<a
								href="https://github.com/andrew-bierman/hare/blob/main/docs/self-hosting.md"
								rel="noreferrer"
							>
								Self-hosting guide
							</a>
						</Button>
					</CardContent>
				</Card>

				<section className="flex flex-col gap-4">
					<h2 className="text-2xl font-semibold tracking-tight">Common topics</h2>
					<div className="grid grid-cols-1 gap-4">
						{SUPPORT_TOPICS.map((topic) => (
							<Card key={topic.title}>
								<CardHeader>
									<CardTitle>{topic.title}</CardTitle>
									<CardDescription>{topic.description}</CardDescription>
								</CardHeader>
							</Card>
						))}
					</div>
				</section>

				<Card>
					<CardHeader>
						<CardTitle>Privacy and account requests</CardTitle>
						<CardDescription>
							For questions about what Hare stores, data export or account deletion, read the{' '}
							<Link to="/privacy" className="underline underline-offset-4">
								Privacy Policy
							</Link>{' '}
							or open a support issue marked &ldquo;privacy&rdquo;.
						</CardDescription>
					</CardHeader>
				</Card>

				<div>
					<Button asChild variant="outline" size="sm">
						<Link to="/">
							<ArrowLeftIcon aria-hidden="true" />
							Back to Hare
						</Link>
					</Button>
				</div>
			</main>
		</div>
	)
}
