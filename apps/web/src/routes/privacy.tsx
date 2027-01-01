import { createFileRoute, Link } from '@tanstack/react-router'
import { ArrowLeftIcon } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Separator } from '@/components/ui/separator'

export const Route = createFileRoute('/privacy')({
	head: () => ({
		meta: [
			{ title: 'Privacy Policy · Hare' },
			{
				name: 'description',
				content:
					'How Hare collects, uses, shares with third-party AI providers, and protects your information.',
			},
		],
	}),
	component: PrivacyPage,
})

function PrivacyPage() {
	return (
		<div className="min-h-svh bg-background text-foreground">
			<header className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
				<Link to="/" className="text-lg font-semibold tracking-tight">
					Hare
				</Link>
				<nav aria-label="Site" className="flex items-center gap-4 text-sm">
					<Link to="/support" className="underline underline-offset-4 hover:text-foreground">
						Support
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
					<h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">
						Privacy &amp; AI data sharing
					</h1>
					<p className="text-sm text-muted-foreground">
						This Privacy Policy explains what information Hare handles, why we handle it, what is
						sent to third-party AI providers, and the choices you have. It applies to the hosted
						Hare service and the Hare apps for iPhone, iPad and Mac.
					</p>
				</div>

				<Card>
					<CardHeader>
						<CardTitle>What is sent to third-party AI providers</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
						<p>
							Hare is an AI agent platform. Answering chats and handling voice calls requires
							sending some of your data to the model, speech-to-text, and text-to-speech providers
							configured for your organization and agents. Hare runs on Cloudflare, and a model you
							choose may come from OpenAI, Anthropic, Google, MiniMax or another provider you add:
						</p>
						<ul className="flex list-disc flex-col gap-2 pl-5">
							<li>
								<strong className="text-foreground">Chat messages:</strong> the messages you send,
								along with the conversation context and agent instructions needed to respond.
							</li>
							<li>
								<strong className="text-foreground">Voice audio:</strong> microphone audio from
								voice calls, plus transcripts and prompts used for speech-to-text and
								text-to-speech.
							</li>
							<li>
								<strong className="text-foreground">Conversation context and tool data:</strong>{' '}
								prior messages, agent configuration, and the tool inputs or results needed to run
								your agent.
							</li>
						</ul>
						<p>
							These third-party AI providers process the data to generate responses, transcriptions,
							and speech under their own terms of service and privacy policies, which Hare does not
							control. Review the terms and privacy policy of each provider configured for your
							organization.
						</p>
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Information we collect</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
						<p>
							<strong className="text-foreground">Account information.</strong> When you sign in
							with GitHub, Apple or email, we receive your name, email address, account image and
							the identifiers needed to keep you signed in. We also store the organizations you
							belong to and your role in them.
						</p>
						<p>
							<strong className="text-foreground">Content you create.</strong> We store the agents
							you configure, their instructions and settings, chat messages, voice transcripts,
							reminders, agent memory, connected app and MCP server configurations, and any files
							you send to an agent.
						</p>
						<p>
							<strong className="text-foreground">Usage and billing data.</strong> We record model
							usage, per-turn and per-agent costs, daily spend caps, credit balance and ledger
							entries so you can see what your agents cost.
						</p>
						<p>
							<strong className="text-foreground">Push notification data.</strong> If you turn on
							notifications in a native app, we store the device token needed to deliver them. You
							can turn notifications off in the app or in your device settings.
						</p>
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>How we use information</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
						<p>
							We use information to run Hare: authenticating you, syncing your agents and chats
							across devices, sending your requests to the models and tools you choose, enforcing
							spend limits, showing usage, providing support and keeping the service secure.
						</p>
						<p>
							We do not sell your personal information, and we do not use your agent content for
							advertising.
						</p>
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Where information is processed and shared</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
						<p>
							Hare runs on Cloudflare (Workers, D1, Durable Objects, AI Gateway and Workers AI),
							which processes and stores data on our behalf. When you choose a model or connect a
							third-party MCP server or account, Hare sends the content needed for that request to
							that provider under their terms and privacy policies.
						</p>
						<p>
							We may disclose information if required by law, to enforce our terms, or to protect
							the rights, safety and security of Hare, our users and the public. Self-hosted
							instances are operated by their own administrators, under their own policies.
						</p>
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Retention, deletion and your choices</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
						<p>
							On Hare for iPhone, iPad, and Mac, you must agree to the AI data-sharing notice before
							chat or voice data is sent to third-party providers. Organization administrators
							control which models and voice providers an agent uses.
						</p>
						<p>
							We keep your information while your account is active so the service works as you
							expect. You can edit or delete agents, chats and other content from the app or through
							the API. To request a copy of your data, contact us through the{' '}
							<Link to="/support" className="underline underline-offset-4">
								Support
							</Link>{' '}
							page.
						</p>
						<p>
							<strong className="text-foreground">Deleting your account.</strong> You can delete
							your account from the account menu on the web, or under Account in the apps. It
							deletes:
						</p>
						<ul className="flex list-disc flex-col gap-2 pl-5">
							<li>
								your name, email address, image, sign-in methods, sessions, connected apps, and
								devices registered for notifications;
							</li>
							<li>
								all your chats, including voice transcripts, agent memory, reminders, schedules,
								files and the accounts you connected to agents, in every organization;
							</li>
							<li>
								every organization only you belong to, with its agents, skills, webhooks, provider
								keys, connection secrets and invitations.
							</li>
						</ul>
						<p>
							If you used Sign in with Apple, we also ask Apple to end Hare&apos;s access to your
							Apple Account. If Apple does not confirm it, or we hold no Apple token for you, your
							account is deleted all the same, and we tell you how to remove Hare from your Apple
							Account yourself.
						</p>
						<p>
							An organization with other members stays with them, including its agents, skills and
							keys, even those you created. If you were its only owner, another member becomes
							owner. Webhooks that send to you, and invitations you sent, are deleted there too.
						</p>
						<p>
							<strong className="text-foreground">What we keep.</strong> If an organization has
							billing history, we keep its billing records for accounting: credit and charge
							amounts, balances, dates, the model and amount of usage, and internal IDs for the
							organization, agent, user and turn. They do not include your name, email or anything
							you wrote, and the organization&apos;s own name is removed.
						</p>
						<p>
							Before January 2, 2027 we kept no list of some stored data, so deleting your account
							does not delete it: prompts and replies of runs started through the API or by older
							workflows, and files and connections of people who were removed from an organization
							before they had any usage there. Newer data is deleted. If this affects you, contact
							us through the Support page.
						</p>
						<p>
							Our hosting provider, Cloudflare, also holds some copies and records for a time after
							your account is gone. We do not use them to bring back a deleted account:
						</p>
						<ul className="flex list-disc flex-col gap-2 pl-5">
							<li>the means to restore databases and chats to an earlier point, for 30 days;</li>
							<li>
								server logs and workflow run records, which can include what a workflow step was
								given and what it returned, for 7 days;
							</li>
							<li>
								a log of the emails we sent, with the address and subject, for 31 days, and a copy
								of each email for about 7 days;
							</li>
							<li>
								a log entry for each call to an AI model, with the model, usage, cost and internal
								IDs. Since December 22, 2026 these do not include your messages or the replies. They
								have no end date, and deleting your account does not delete them;
							</li>
							<li>
								the text and results of web searches agents made. They are stored without your name
								or any ID, so we cannot tell whose they were. They have no end date either.
							</li>
						</ul>
						<p>
							AI providers and other services you connected keep what they already received under
							their own policies.
						</p>
					</CardContent>
				</Card>

				<Card>
					<CardHeader>
						<CardTitle>Children, changes and contact</CardTitle>
					</CardHeader>
					<CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
						<p>
							Hare is not directed to children under 13, and we do not knowingly collect personal
							information from them.
						</p>
						<p>
							We may update this policy as Hare changes. When we make material changes we will
							update this page and, where appropriate, notify you in the app.
						</p>
						<p>
							Questions about privacy? Visit the{' '}
							<Link to="/support" className="underline underline-offset-4">
								Support
							</Link>{' '}
							page or open an issue at{' '}
							<a
								href="https://github.com/andrew-bierman/hare/issues"
								className="underline underline-offset-4"
							>
								github.com/andrew-bierman/hare
							</a>
							.
						</p>
					</CardContent>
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
