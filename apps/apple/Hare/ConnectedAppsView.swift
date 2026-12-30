import Accessibility
import HareKit
import HareUI
import SwiftUI

/// This member's connection to each of the agent's MCP servers, opened from the chat toolbar and the settings
/// menu. Ready servers can be restarted, failed ones retried, and servers awaiting sign-in opened in the browser;
/// refused URLs only say why. Servers a sub-agent needs the member to connect are listed under its name.
struct ConnectedAppsView: View {
	let session: ChatSession
	@Environment(\.dismiss) private var dismiss

	var body: some View {
		NavigationStack {
			ConnectedAppsListContent(session: session)
				.navigationTitle("MCP Apps")
				#if os(iOS)
					.navigationBarTitleDisplayMode(.inline)
				#endif
				.toolbar {
					ToolbarItem(placement: .confirmationAction) {
						Button("Done") { dismiss() }
							.accessibilityHint("Closes MCP Apps")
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
}

/// Shared MCP server list used by both `ConnectedAppsView` and `ChatContextSheet`.
struct ConnectedAppsListContent: View {
	let session: ChatSession
	@Environment(\.openURL) private var openURL
	@State private var busyServer: String?
	/// Why the last restart, retry or connect failed.
	@State private var connectError: String?
	@State private var actionSuccessCount = 0
	/// The measured list width; rows reflow into two columns on wide displays but stay one column on compact
	/// width and at accessibility Dynamic Type sizes.
	@State private var listWidth: CGFloat?
	@Environment(\.dynamicTypeSize) private var dynamicTypeSize
	#if os(iOS)
		@Environment(\.horizontalSizeClass) private var sizeClass
	#endif

	private struct SubAgentRef {
		let id: String
		let name: String
	}

	private struct SubAgentConnection: Identifiable {
		let agentId: String
		let agentName: String
		let server: McpServerStatus
		var id: String { "\(agentId):\(server.name)" }
	}

	private var subAgentRows: [SubAgentConnection] {
		session.subAgentMcpServers.flatMap { agent in
			agent.serversNeedingAction.map { server in
				SubAgentConnection(agentId: agent.agentId, agentName: agent.agentName, server: server)
			}
		}
	}

	var body: some View {
		List {
			if !session.mcpServers.isEmpty {
				Section {
					laidOutRows(session.mcpServers) { server in
						row(for: server, subAgent: nil)
					}
				} footer: {
					Text("MCP Apps are the agent's connected MCP servers. It can use their tools once each is connected.")
				}
			}
			ForEach(session.subAgentMcpServers.filter { !$0.serversNeedingAction.isEmpty }) { agent in
				Section {
					laidOutRows(connections(for: agent)) { connection in
						row(
							for: connection.server,
							subAgent: SubAgentRef(id: connection.agentId, name: connection.agentName)
						)
					}
				} header: {
					Text(agent.agentName)
				} footer: {
					Text("MCP Apps \(agent.agentName) needs you to connect. The sign-in is kept by \(agent.agentName).")
				}
			}
			if let connectError {
				Section {
					HareInlineErrorView(connectError)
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
			if session.mcpServers.isEmpty && subAgentRows.isEmpty {
				ContentUnavailableView(
					"No MCP Apps", systemImage: "powerplug",
					description: Text("Add MCP servers in this agent's settings.")
				)
			}
		}
		.hareSensoryFeedback(.success, trigger: actionSuccessCount)
		.hareSensoryFeedback(.error, trigger: connectError != nil)
		.task {
			await session.refreshSubAgentMcpServers()
		}
	}

	private func connections(for agent: SubAgentMcpStatus) -> [SubAgentConnection] {
		agent.serversNeedingAction.map { server in
			SubAgentConnection(agentId: agent.agentId, agentName: agent.agentName, server: server)
		}
	}

	/// The compact list rows, or a two-column grid when the measured width and width class have room for both.
	@ViewBuilder
	private func laidOutRows<Row: Identifiable, Content: View>(
		_ rows: [Row],
		@ViewBuilder content: @escaping (Row) -> Content
	) -> some View {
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
				ForEach(rows) { row in
					content(row)
				}
			}
			.frame(maxWidth: metrics.contentWidth, alignment: .leading)
		} else {
			ForEach(rows) { row in
				content(row)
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

	private func row(for server: McpServerStatus, subAgent: SubAgentRef?) -> some View {
		HStack(alignment: .top, spacing: HareSpacing.sm) {
			VStack(alignment: .leading, spacing: 2) {
				HStack(spacing: HareSpacing.xs) {
					Text(server.name)
						.font(HareTypography.body)
					if let toolCount = server.toolCount, toolCount > 0 {
						HareBadge("\(toolCount) tools", tone: .neutral)
					}
				}
				Text(server.stateText)
					.font(HareTypography.caption)
					.foregroundStyle(.secondary)
					.accessibilityIdentifier(identifier("state", server: server, subAgent: subAgent))
				if let transport = server.transport {
					Text(transport)
						.font(HareTypography.caption2)
						.foregroundStyle(.tertiary)
				}
			}
			Spacer()
			if busyServer == busyKey(for: server, subAgent: subAgent) {
				ProgressView()
					.controlSize(.small)
					.accessibilityLabel("Updating \(accessibleName(for: server, subAgent: subAgent))")
			}
			control(for: server, subAgent: subAgent)
				.buttonStyle(.bordered)
		}
		.frame(maxWidth: .infinity, alignment: .leading)
	}

	@ViewBuilder
	private func control(for server: McpServerStatus, subAgent: SubAgentRef?) -> some View {
		switch server.state {
		case .authenticating:
			Button("Connect") {
				if let subAgent {
					connectAndOpen(server, subAgent: subAgent)
				} else if let url = server.signInURL {
					openURL(url)
				}
			}
			.disabled(subAgent == nil ? server.signInURL == nil : busyServer != nil)
			.accessibilityLabel("Connect \(accessibleName(for: server, subAgent: subAgent))")
			.accessibilityHint("Opens sign-in in your browser for this connected app.")
			.accessibilityIdentifier(identifier("connect", server: server, subAgent: subAgent))
		case .failed:
			Button("Retry") { reconnect(server, subAgent: subAgent) }
				.disabled(busyServer != nil)
				.accessibilityLabel("Retry \(accessibleName(for: server, subAgent: subAgent))")
				.accessibilityHint("Attempts to reconnect this MCP server.")
				.accessibilityIdentifier(identifier("retry", server: server, subAgent: subAgent))
		case .connected, .ready:
			if subAgent == nil {
				Menu("Controls") {
					Button("Reconnect", systemImage: "arrow.clockwise") {
						reconnect(server, subAgent: subAgent)
					}
					Button("Refresh Tools", systemImage: "wrench.and.screwdriver") {
						runControl(server) { try await session.refreshMcpTools(name: server.name) }
					}
					Button("Disconnect", systemImage: "bolt.slash") {
						runControl(server) { try await session.disconnectMcpServer(name: server.name) }
					}
					if server.authState == "authenticated" {
						Button("Sign Out", systemImage: "rectangle.portrait.and.arrow.right", role: .destructive) {
							runControl(server) { try await session.signOutMcpServer(name: server.name) }
						}
					}
				}
				.disabled(busyServer != nil)
				.accessibilityLabel("Controls \(accessibleName(for: server, subAgent: subAgent))")
				.accessibilityIdentifier(identifier("restart", server: server, subAgent: subAgent))
			} else {
				Button("Restart") { reconnect(server, subAgent: subAgent) }
					.disabled(busyServer != nil)
					.accessibilityLabel("Restart \(accessibleName(for: server, subAgent: subAgent))")
					.accessibilityIdentifier(identifier("restart", server: server, subAgent: subAgent))
			}
		case .connecting, .discovering:
			Button("Restart") { reconnect(server, subAgent: subAgent) }
				.disabled(busyServer != nil)
				.accessibilityLabel("Restart \(accessibleName(for: server, subAgent: subAgent))")
				.accessibilityIdentifier(identifier("restart", server: server, subAgent: subAgent))
		case .rejected:
			EmptyView()
		}
	}

	private func accessibleName(for server: McpServerStatus, subAgent: SubAgentRef?) -> String {
		if let subAgent { return "\(server.name) for \(subAgent.name)" }
		return server.name
	}

	private func identifier(_ action: String, server: McpServerStatus, subAgent: SubAgentRef?) -> String {
		if let subAgent {
			return "mcpServer.subAgent.\(subAgent.id).\(server.name).\(action)"
		}
		return "mcpServer.\(server.name).\(action)"
	}

	private func busyKey(for server: McpServerStatus, subAgent: SubAgentRef?) -> String {
		if let subAgent { return "\(subAgent.id):\(server.name)" }
		return server.name
	}

	/// Calls the sub-agent's connect RPC and opens the sign-in URL the answer carries.
	private func connectAndOpen(_ server: McpServerStatus, subAgent: SubAgentRef) {
		guard busyServer == nil else { return }
		busyServer = busyKey(for: server, subAgent: subAgent)
		Task {
			defer { busyServer = nil }
			do {
				let next = try await session.connectSubAgentMcpServer(agentId: subAgent.id, name: server.name)
				connectError = nil
				actionSuccessCount += 1
				if let url = next.signInURL { openURL(url) }
			} catch {
				report(error, server: server, subAgent: subAgent)
			}
		}
	}

	private func reconnect(_ server: McpServerStatus, subAgent: SubAgentRef?) {
		guard busyServer == nil else { return }
		busyServer = busyKey(for: server, subAgent: subAgent)
		Task {
			defer { busyServer = nil }
			do {
				if let subAgent {
					_ = try await session.connectSubAgentMcpServer(agentId: subAgent.id, name: server.name)
				} else {
					try await session.connectMcpServer(name: server.name)
				}
				connectError = nil
				actionSuccessCount += 1
			} catch {
				report(error, server: server, subAgent: subAgent)
			}
		}
	}

	private func runControl(
		_ server: McpServerStatus,
		operation: @escaping @Sendable () async throws -> Void
	) {
		guard busyServer == nil else { return }
		busyServer = busyKey(for: server, subAgent: nil)
		Task {
			defer { busyServer = nil }
			do {
				try await operation()
				connectError = nil
				actionSuccessCount += 1
			} catch {
				report(error, server: server, subAgent: nil)
			}
		}
	}

	private func report(_ error: any Error, server: McpServerStatus, subAgent: SubAgentRef?) {
		let message = "\(accessibleName(for: server, subAgent: subAgent)): \(error.localizedDescription)"
		connectError = message
		AccessibilityNotification.Announcement(message).post()
	}
}
