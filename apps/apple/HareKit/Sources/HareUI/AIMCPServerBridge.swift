#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import HareKit
import SwiftUI

/// Aggregated health rollup for an agent's MCP server fleet across all Apple platforms.
public struct HareMCPFleetSummary: Equatable, Sendable {
	public let totalServers: Int
	public let connectedCount: Int
	public let attentionCount: Int
	public let totalTools: Int

	public init(
		totalServers: Int,
		connectedCount: Int,
		attentionCount: Int,
		totalTools: Int
	) {
		self.totalServers = totalServers
		self.connectedCount = connectedCount
		self.attentionCount = attentionCount
		self.totalTools = totalTools
	}
}

/// Computes a single-pass health rollup for an agent's MCP servers.
public func hareMCPFleetSummary(from servers: [McpServerStatus]) -> HareMCPFleetSummary {
	var connected = 0
	var attention = 0
	var tools = 0
	for server in servers {
		switch server.state {
		case .connected, .ready:
			connected += 1
		case .authenticating, .failed, .rejected:
			attention += 1
		case .connecting, .discovering, .disconnected:
			break
		}
		if let count = server.toolCount, count > 0 {
			tools += count
		} else if let list = server.tools {
			tools += list.count
		}
	}
	return HareMCPFleetSummary(
		totalServers: servers.count,
		connectedCount: connected,
		attentionCount: attention,
		totalTools: tools
	)
}

/// Compact Liquid Glass fleet health header summarizing connected MCP servers, attention count, and tool totals.
public struct HareMCPFleetHeaderCard: View, Equatable {
	private let summary: HareMCPFleetSummary

	public init(summary: HareMCPFleetSummary) {
		self.summary = summary
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.summary == rhs.summary
	}

	private var statusSymbol: String {
		if summary.attentionCount > 0 { return "exclamationmark.triangle.fill" }
		if summary.connectedCount == summary.totalServers, summary.totalServers > 0 {
			return "checkmark.circle.fill"
		}
		return "powerplug"
	}

	private var statusTint: Color {
		if summary.attentionCount > 0 { return HareColors.warning }
		if summary.connectedCount == summary.totalServers, summary.totalServers > 0 {
			return HareColors.success
		}
		return HareColors.accent
	}

	public var body: some View {
		HStack(spacing: HareSpacing.sm) {
			Image(systemName: statusSymbol)
				.foregroundStyle(statusTint)
				.accessibilityHidden(true)
			Text("\(summary.connectedCount) of \(summary.totalServers) connected")
				.font(HareTypography.subheadline.weight(.medium))
				.monospacedDigit()
			Spacer(minLength: HareSpacing.xs)
			if summary.attentionCount > 0 {
				HareBadge("\(summary.attentionCount) need action", tone: .warning)
			}
			if summary.totalTools > 0 {
				HareBadge("\(summary.totalTools) tools", tone: .info)
			}
		}
		.padding(.horizontal, HareSpacing.md)
		.padding(.vertical, HareSpacing.sm)
		.hareGlassSurface(style: .regular, cornerRadius: HareRadius.md)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.md, style: .continuous)
				.strokeBorder(
					summary.attentionCount > 0
						? HareColors.warning.opacity(0.35)
						: HareColors.separator.opacity(0.3)
				)
		)
		.accessibilityElement(children: .combine)
		.accessibilityIdentifier("mcpFleetSummary")
	}
}

#if !os(watchOS) && !os(tvOS)
/// Maps `HareKit.McpServerStatus.State` onto `AIElementsSwift.AIMCPConnectionState`.
public func hareAIMCPConnectionState(for state: McpServerStatus.State) -> AIMCPConnectionState {
	switch state {
	case .connected, .ready: .connected
	case .connecting, .discovering: .connecting
	case .authenticating: .authRequired
	case .failed: .degraded
	case .rejected, .disconnected: .disconnected
	}
}

/// Maps a Hare MCP transport string onto `AIElementsSwift.AIMCPTransport`.
public func hareAIMCPTransport(for transport: String?) -> AIMCPTransport {
	guard let normalized = transport?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() else {
		return .streamableHTTP
	}
	switch normalized {
	case "sse":
		return .sse
	case "stdio":
		return .stdio
	default:
		return .streamableHTTP
	}
}

/// Maps a `HareKit.McpServerStatus` onto `AIElementsSwift.AIMCPServerDescriptor`.
public func hareAIMCPServerDescriptor(from server: McpServerStatus) -> AIMCPServerDescriptor {
	let isEnabled = server.disabled != true
	let tools = (server.tools ?? []).map { toolName in
		AIMCPToolDescriptor(name: toolName, isEnabled: isEnabled)
	}
	let detail: String? = if let error = server.error, !error.isEmpty {
		error
	} else if server.state == .authenticating {
		server.stateText
	} else {
		nil
	}
	return AIMCPServerDescriptor(
		id: server.id,
		name: server.name,
		endpoint: server.url,
		transport: hareAIMCPTransport(for: server.transport),
		state: hareAIMCPConnectionState(for: server.state),
		tools: tools,
		statusDetail: detail
	)
}

/// Bridges a `HareKit.McpServerStatus` onto `AIElementsSwift.AIMCPServerCard` with Hare theme tokens
/// and `Equatable` diffing.
public struct HareAIMCPServerCard: View, Equatable {
	private let server: McpServerStatus
	private let initiallyExpanded: Bool
	private let onReconnect: ((McpServerStatus) -> Void)?

	public init(
		server: McpServerStatus,
		initiallyExpanded: Bool = false,
		onReconnect: ((McpServerStatus) -> Void)? = nil
	) {
		self.server = server
		self.initiallyExpanded = initiallyExpanded
		self.onReconnect = onReconnect
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.server == rhs.server && lhs.initiallyExpanded == rhs.initiallyExpanded
	}

	public var body: some View {
		let descriptor = hareAIMCPServerDescriptor(from: server)
		AIMCPServerCard(
			descriptor,
			initiallyExpanded: initiallyExpanded,
			onReconnect: onReconnect.map { handler in
				{ _ in handler(server) }
			}
		)
		.hareAIElementsTheme()
	}
}
#endif
