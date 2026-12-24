import { createFileRoute, Link } from '@tanstack/react-router'
import { Separator } from '@/components/ui/separator'

export const Route = createFileRoute('/privacy')({
	component: Privacy,
})

function Privacy() {
	return (
		<div className="min-h-svh bg-background text-foreground">
			<header className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
				<Link to="/" className="text-lg font-semibold tracking-tight">
					Hare
				</Link>
				<Link
					to="/sign-in"
					search={{ error: undefined }}
					className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground"
				>
					Sign in
				</Link>
			</header>

			<Separator />

			<main className="mx-auto flex max-w-3xl flex-col gap-10 px-4 py-12 sm:px-6 sm:py-16">
				<div className="flex flex-col gap-3">
					<h1 className="text-3xl font-semibold tracking-tight">Privacy &amp; AI data sharing</h1>
					<p className="text-muted-foreground">
						Hare is an AI agent platform. Answering chats and handling voice calls requires sending
						some of your data to third-party AI providers. This page explains what is shared and how
						those providers handle it.
					</p>
				</div>

				<section className="flex flex-col gap-4">
					<h2 className="text-xl font-semibold tracking-tight">
						What is sent to third-party AI providers
					</h2>
					<ul className="flex list-disc flex-col gap-3 pl-5 text-muted-foreground">
						<li>
							<span className="font-medium text-foreground">Chat messages:</span> the messages you
							send, along with the conversation context and agent instructions needed to respond.
						</li>
						<li>
							<span className="font-medium text-foreground">Voice audio:</span> microphone audio
							from voice calls, plus transcripts and prompts used for speech-to-text and
							text-to-speech.
						</li>
						<li>
							<span className="font-medium text-foreground">
								Conversation context and tool data:
							</span>{' '}
							prior messages, agent configuration, and the tool inputs or results needed to run your
							agent.
						</li>
					</ul>
				</section>

				<section className="flex flex-col gap-4">
					<h2 className="text-xl font-semibold tracking-tight">Who receives it</h2>
					<p className="text-muted-foreground">
						Hare sends this data to the model, speech-to-text, and text-to-speech providers
						configured for your organization and agents. The specific providers depend on those
						settings. These third parties process the data to generate responses, transcriptions,
						and speech under their own terms of service and privacy policies.
					</p>
					<p className="text-muted-foreground">
						Hare does not control how a third-party provider handles data under its own policies.
						Review the terms and privacy policy of each provider configured for your organization.
					</p>
				</section>

				<section className="flex flex-col gap-4">
					<h2 className="text-xl font-semibold tracking-tight">Other data Hare stores</h2>
					<p className="text-muted-foreground">
						Hare also stores your account details from sign-in (such as name, email, avatar, and
						user ID), organization membership, agent settings, conversation history, and usage or
						cost records. Hare uses this data to operate the service and does not use it to track
						you across other apps or websites.
					</p>
				</section>

				<section className="flex flex-col gap-4">
					<h2 className="text-xl font-semibold tracking-tight">Your choices</h2>
					<p className="text-muted-foreground">
						Organization administrators control which models and voice providers an agent uses. On
						Hare for iPhone, iPad, and Mac, you must agree to the AI data-sharing notice before chat
						or voice data is sent to third-party providers. You can sign out at any time. For
						access, export, or deletion requests, contact your organization&rsquo;s administrator.
					</p>
				</section>
			</main>

			<Separator />

			<footer className="mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-4 px-4 py-6 text-sm text-muted-foreground sm:px-6">
				<Link to="/" className="underline underline-offset-4 hover:text-foreground">
					Back to Hare
				</Link>
				<Link
					to="/sign-in"
					search={{ error: undefined }}
					className="underline underline-offset-4 hover:text-foreground"
				>
					Sign in with GitHub
				</Link>
			</footer>
		</div>
	)
}
