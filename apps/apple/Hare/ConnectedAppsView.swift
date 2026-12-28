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
	/// The measured list width; rows reflow into two columns on wide displays but stay one column on compact
	/// width and at accessibility Dynamic Type sizes.
	@State private var listWidth: CGFloat?
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	var body: some View {
		NavigationStack {
			List {
				Section {
					serverRows
				} footer: {
					Text("MCP Apps are the agent's connected MCP servers. It can use their tools once each is connected.")
				}
				if let connectError {
					Section {
						Label(connectError, systemImage: "exclamationmark.triangle")
							.foregroundStyle(.red)
							.accessibilityIdentifier("mcpConnectError")
					}
				}
			}
			.onGeometryChange(for: CGFloat.self) { geometry in
				geometry.size.width
			} action: { newWidth in
				if listWidth == nil || abs((listWidth ?? 0) - newWidth) > 1 {
					listWidth = newWidth
				}
			}
			.overlay {
				if session.mcpServers.isEmpty {
					ContentUnavailableView(
						"No MCP Apps", systemImage: "powerplug",
						description: Text("Add MCP servers in this agent's settings.")
					)
				}
			}
			.navigationTitle("MCP Apps")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .confirmationAction) {
					Button("Done", systemImage: "checkmark") { dismiss() }
				}
			}
			// Lone dismissal button in a sheet: horizontal chrome costs less width than a vertical bar.
			.duoDisablesVerticalToolbar()
		}
		#if os(macOS)
			// A list has no height of its own in a Mac sheet.
			.frame(minWidth: 420, minHeight: 320)
		#endif
	}

	/// The compact list rows, or a two-column grid when the measured width and width class have room for both.
	@ViewBuilder
	private var serverRows: some View {
		// 280pt minimum leaves room for the list's row insets once two columns are laid out inside it.
		let metrics = makeLayoutMetrics(
			width: listWidth, widthClass: widthClass, isAccessibilitySize: dynamicTypeSize.isAccessibilitySize,
			minimumColumnWidth: 280)
		if metrics.columnCount > 1 {
			LazyVGrid(
				columns: Array(
					repeating: GridItem(.flexible(), spacing: metrics.spacing, alignment: .topLeading),
					count: metrics.columnCount),
				alignment: .leading,
				spacing: metrics.spacing
			) {
				ForEach(session.mcpServers) { server in
					row(for: server)
				}
			}
			.frame(maxWidth: metrics.contentWidth, alignment: .leading)
		} else {
			ForEach(session.mcpServers) { server in
				row(for: server)
			}
		}
	}

	private var widthClass: AdaptiveWidthClass {
		#if os(iOS)
			if sizeClass == .compact { return .compact }
			if sizeClass == .regular { return .regular }
		#endif
		return .regular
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
		.frame(maxWidth: .infinity, alignment: .leading)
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
