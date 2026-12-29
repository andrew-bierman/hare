import HareKit
import HareUI
import SwiftUI

/// Native Help & Support screen matching `apps/web/src/routes/support.tsx`.
struct SupportView: View {
	private struct Topic: Identifiable {
		let id: String
		let title: String
		let description: String

		init(_ title: String, _ description: String) {
			self.id = title
			self.title = title
			self.description = description
		}
	}

	private static let topics: [Topic] = [
		Topic(
			"Signing in",
			"Use Continue with GitHub, Continue with Apple or email and password, depending on how your Hare instance is set up. The hosted service is invite-only while billing is being built, so a GitHub account must be on the allowlist until you receive an invite."
		),
		Topic(
			"Invites and teams",
			"Open an invite link while signed in to your Hare account to join an organization. If a link says it is expired, revoked or already used, ask an organization Owner or Manager to send a new one."
		),
		Topic(
			"Agents, chat and tools",
			"Each agent keeps its own versioned configuration. If a model, tool or MCP connection is not working, check the agent settings for that agent, confirm any required account connection is still authorized, and try a new chat message."
		),
		Topic(
			"Usage, spend and billing",
			"Per-turn costs, daily agent and organization caps, and credit balance are shown in Usage and Admin. If a turn is blocked, check the spend caps and your organization balance."
		),
		Topic(
			"Self-hosting",
			"Hare can run in your own Cloudflare account. Setup, required bindings and secrets are documented in the repository."
		),
	]

	var body: some View {
		Form {
			Section {
				Link(destination: URL(string: "https://github.com/andrew-bierman/hare/issues")!) {
					Label("Open a Support Issue on GitHub", systemImage: "exclamationmark.bubble")
				}
				.accessibilityHint("Opens the Hare GitHub issues page in your browser")
				Link(destination: URL(string: "https://github.com/andrew-bierman/hare/blob/main/docs/self-hosting.md")!) {
					Label("Self-Hosting Guide", systemImage: "book")
				}
				.accessibilityHint("Opens the Hare self-hosting guide in your browser")
			} header: {
				Text("Contact Us")
			} footer: {
				Text("Include the app you are using (iPhone, iPad or Mac), what you expected, and what happened. Never post passwords, API keys, session cookies, or private chat content in a public issue.")
			}

			Section("Topics") {
				ForEach(Self.topics) { topic in
					VStack(alignment: .leading, spacing: HareSpacing.xs) {
						Text(topic.title)
							.font(HareTypography.headline)
						Text(topic.description)
							.font(HareTypography.subheadline)
							.foregroundStyle(.secondary)
					}
					.padding(.vertical, HareSpacing.xxs)
				}
			}
		}
		.formStyle(.grouped)
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
		.navigationTitle("Help & Support")
	}
}
