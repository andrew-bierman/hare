#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import HareKit
import SwiftUI
import Testing
@testable import HareUI

@Suite("HareUI MCP server fleet bridge")
struct AIMCPServerBridgeTests {
	@Test func summarizesFleetHealthAndToolTotals() {
		let servers = [
			McpServerStatus(
				name: "github",
				url: "https://mcp.github.example",
				state: .ready,
				transport: "streamable-http",
				toolCount: 8,
				tools: ["list_prs", "create_issue"]
			),
			McpServerStatus(
				name: "linear",
				url: "https://mcp.linear.example",
				state: .authenticating,
				authUrl: "https://linear.app/oauth",
				transport: "sse"
			),
			McpServerStatus(
				name: "sentry",
				url: "https://mcp.sentry.example",
				state: .failed,
				error: "Upstream 503",
				tools: ["list_issues", "get_trace", "resolve_issue"]
			),
			McpServerStatus(
				name: "local",
				url: "https://mcp.local.example",
				state: .connecting,
				transport: "stdio"
			),
		]

		let summary = hareMCPFleetSummary(from: servers)
		#expect(summary.totalServers == 4)
		#expect(summary.connectedCount == 1)
		#expect(summary.attentionCount == 2)
		#expect(summary.totalTools == 11)
	}

	@MainActor
	@Test func fleetHeaderCardIsEquatable() {
		let s1 = HareMCPFleetSummary(totalServers: 3, connectedCount: 2, attentionCount: 1, totalTools: 14)
		let s2 = HareMCPFleetSummary(totalServers: 3, connectedCount: 3, attentionCount: 0, totalTools: 14)
		#expect(HareMCPFleetHeaderCard(summary: s1) == HareMCPFleetHeaderCard(summary: s1))
		#expect(HareMCPFleetHeaderCard(summary: s1) != HareMCPFleetHeaderCard(summary: s2))
	}

	#if !os(watchOS) && !os(tvOS)
	@Test func mapsStatesTransportsAndServerDescriptors() {
		#expect(hareAIMCPConnectionState(for: .ready) == .connected)
		#expect(hareAIMCPConnectionState(for: .connected) == .connected)
		#expect(hareAIMCPConnectionState(for: .connecting) == .connecting)
		#expect(hareAIMCPConnectionState(for: .discovering) == .connecting)
		#expect(hareAIMCPConnectionState(for: .authenticating) == .authRequired)
		#expect(hareAIMCPConnectionState(for: .failed) == .degraded)
		#expect(hareAIMCPConnectionState(for: .rejected) == .disconnected)

		#expect(hareAIMCPTransport(for: "sse") == .sse)
		#expect(hareAIMCPTransport(for: " STDIO ") == .stdio)
		#expect(hareAIMCPTransport(for: "streamable-http") == .streamableHTTP)
		#expect(hareAIMCPTransport(for: nil) == .streamableHTTP)

		let server = McpServerStatus(
			name: "github",
			url: "https://mcp.github.example",
			state: .failed,
			error: "Token expired",
			transport: "sse",
			tools: ["list_prs", "get_issue"],
			disabled: true
		)
		let descriptor = hareAIMCPServerDescriptor(from: server)
		#expect(descriptor.id == "github")
		#expect(descriptor.endpoint == "https://mcp.github.example")
		#expect(descriptor.transport == .sse)
		#expect(descriptor.state == .degraded)
		#expect(descriptor.statusDetail == "Token expired")
		#expect(descriptor.tools.count == 2)
		#expect(descriptor.enabledToolCount == 0)
	}

	@MainActor
	@Test func mcpServerBridgeCardIsEquatable() {
		let s1 = McpServerStatus(name: "github", url: "https://mcp.github.example", state: .ready, tools: ["list_prs"])
		let s2 = McpServerStatus(name: "github", url: "https://mcp.github.example", state: .failed, error: "503")
		#expect(HareAIMCPServerCard(server: s1) == HareAIMCPServerCard(server: s1))
		#expect(HareAIMCPServerCard(server: s1) != HareAIMCPServerCard(server: s2))
		#expect(HareAIMCPServerCard(server: s1, initiallyExpanded: false) != HareAIMCPServerCard(server: s1, initiallyExpanded: true))
	}
	#endif
}
