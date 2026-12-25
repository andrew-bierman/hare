import Accessibility
import HareKit
import SwiftUI

/// This member's connection to each of the agent's MCP servers, opened from the chat toolbar and the settings
/// menu. Ready servers can be restarted, failed ones retried, and servers awaiting sign-in opened in the browser;
/// refused URLs only say why.
struct ConnectedAppsView: View {
	let session: ChatSession
	@Environment(\.dismiss) private var dismiss
	@Environment(\.openURL) private var openURL
	@State private var busyServer: String?
	/// Why the last restart or retry failed.
	@State private var connectError: String?

	var body: some View {
		NavigationStack {
			List {
				Section {
					ForEach(session.mcpServers) { server in
						row(for: server)
					}
				} footer: {
					Text("The agent can use an app's tools once it is connected.")
				}
				if let connectError {
					Section {
						Label(connectError, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
							.accessibilityIdentifier("mcpConnectError")
					}
				}
			}
			.overlay {
				if session.mcpServers.isEmpty {
					ContentUnavailableView(
						"No Connected Apps", systemImage: "powerplug",
						description: Text("Add MCP servers in this agent's settings.")
					)
				}
			}
			.navigationTitle("Connected Apps")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .confirmationAction) {
					Button("Done") { dismiss() }
				}
			}
		}
		#if os(macOS)
			// A list has no height of its own in a Mac sheet.
			.frame(minWidth: 420, minHeight: 320)
		#endif
	}

	private func row(for server: McpServerStatus) -> some View {
		HStack {
			VStack(alignment: .leading) {
				Text(server.name)
				Text(server.stateText)
					.font(.caption)
					.foregroundStyle(.secondary)
					.accessibilityIdentifier("mcpServer.\(server.name).state")
			}
			Spacer()
			control(for: server)
				.buttonStyle(.bordered)
		}
	}

	@ViewBuilder
	private func control(for server: McpServerStatus) -> some View {
		switch server.state {
		case .authenticating:
			Button("Connect") {
				if let url = server.signInURL { openURL(url) }
			}
			.disabled(server.signInURL == nil)
			.accessibilityLabel("Connect \(server.name)")
			.accessibilityIdentifier("mcpServer.\(server.name).connect")
		case .failed:
			Button("Retry") { reconnect(server) }
				.disabled(busyServer != nil)
				.accessibilityLabel("Retry \(server.name)")
				.accessibilityIdentifier("mcpServer.\(server.name).retry")
		case .connected, .ready, .connecting, .discovering:
			Button("Restart") { reconnect(server) }
				.disabled(busyServer != nil)
				.accessibilityLabel("Restart \(server.name)")
				.accessibilityIdentifier("mcpServer.\(server.name).restart")
		case .rejected:
			EmptyView()
		}
	}

	private func reconnect(_ server: McpServerStatus) {
		guard busyServer == nil else { return }
		busyServer = server.name
		Task {
			defer { busyServer = nil }
			do {
				try await session.connectMcpServer(name: server.name)
				connectError = nil
			} catch {
				let message = "\(server.name): \(error.localizedDescription)"
				connectError = message
				AccessibilityNotification.Announcement(message).post()
			}
		}
	}
}
