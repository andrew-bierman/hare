import Foundation
import Testing

@testable import HareKit

@MainActor
struct SubAgentMcpTests {
	let agent = FakeAgent()
	let defaults = TestDefaults.make()

	func session() -> ChatSession {
		let agent = agent
		return ChatSession(
			agentID: "agent-1", connector: { await agent.connect() }, defaults: defaults,
			retryDelay: { _ in .milliseconds(1) }
		)
	}

	func connected(_ session: ChatSession) async throws -> (FakeSocket, Task<Void, Never>) {
		let task = Task { await session.run() }
		await eventually { await agent.latest != nil }
		let socket = try #require(await agent.latest)
		await socket.push(["type": "cf_agent_chat_messages", "messages": []])
		await socket.push(["type": "cf_agent_identity", "name": "agent-1.user-1", "agent": "hare-chat"])
		await eventually { session.status == .connected }
		return (socket, task)
	}

	func reconnect(_ socket: FakeSocket) async throws -> FakeSocket {
		let count = await agent.sockets.count
		await socket.drop()
		await eventually { await agent.sockets.count == count + 1 }
		let next = try #require(await agent.latest)
		await eventually { await !next.sent("cf_agent_stream_resume_request").isEmpty }
		return next
	}

	func rpcCall(_ socket: FakeSocket, _ method: String, after count: Int = 0) async throws -> JSONValue {
		await eventually { await socket.sent("rpc").filter { $0["method"]?.string == method }.count > count }
		let calls = await socket.sent("rpc").filter { $0["method"]?.string == method }
		return try #require(calls.dropFirst(count).first)
	}

	func answer(
		_ socket: FakeSocket, _ method: String, after count: Int = 0, with result: JSONValue
	) async throws -> JSONValue {
		let call = try await rpcCall(socket, method, after: count)
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": true, "done": true, "result": result])
		return call
	}

	@discardableResult
	func refuse(
		_ socket: FakeSocket, _ method: String, after count: Int = 0, error: String
	) async throws -> JSONValue {
		let call = try await rpcCall(socket, method, after: count)
		await socket.push(["type": "rpc", "id": call["id"] ?? .null, "success": false, "error": .string(error)])
		return call
	}

	func mcpStatus(
		_ name: String, state: String, authUrl: String? = nil, error: String? = nil
	) -> JSONValue {
		[
			"name": .string(name), "url": .string("https://mcp.example.com/\(name)"),
			"state": .string(state), "authUrl": authUrl.map { JSONValue.string($0) } ?? .null,
			"error": error.map { JSONValue.string($0) } ?? .null,
		]
	}

	func subAgent(_ agentId: String, _ agentName: String, _ servers: [JSONValue]) -> JSONValue {
		["agentId": .string(agentId), "agentName": .string(agentName), "servers": .array(servers)]
	}

	@Test func decodesSubAgentStatusAndExposesServersNeedingAction() throws {
		let raw = subAgent("sub-1", "Researcher", [
			mcpStatus("linear", state: "authenticating", authUrl: "https://login.example.com/linear"),
			mcpStatus("github", state: "ready"),
			mcpStatus("sentry", state: "failed", error: "Timed out."),
			mcpStatus("legacy", state: "rejected", error: "Use https."),
		])
		let decoded = try ChatSession.decode(SubAgentMcpStatus.self, from: raw)
		#expect(decoded.id == "sub-1")
		#expect(decoded.agentId == "sub-1")
		#expect(decoded.agentName == "Researcher")
		#expect(decoded.servers.count == 4)
		#expect(decoded.servers.first?.signInURL?.absoluteString == "https://login.example.com/linear")
		#expect(decoded.serversNeedingAction.map(\.name) == ["linear", "sentry", "legacy"])
		#expect(decoded.serversNeedingAction.allSatisfy { $0.needsAction })
	}

	@Test func getSubAgentMcpStatusLoadsOnConnectAndReconnect() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		let first = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [
				mcpStatus("linear", state: "authenticating", authUrl: "https://login.example.com/linear"),
				mcpStatus("github", state: "ready"),
			]),
			subAgent("sub-2", "Writer", [mcpStatus("sentry", state: "failed", error: "Timed out.")]),
		])
		#expect(first["args"] == [])
		await eventually { session.subAgentMcpServers.count == 2 }
		#expect(session.subAgentMcpServers.map(\.agentName) == ["Researcher", "Writer"])
		#expect(session.subAgentMcpServers[0].serversNeedingAction.map(\.name) == ["linear"])
		#expect(session.subAgentMcpServers[1].serversNeedingAction.map(\.name) == ["sentry"])
		#expect(session.mcpServersNeedingActionCount == 2)
		#expect(session.hasUnfinishedSubAgentMcpServers)

		let second = try await reconnect(socket)
		let resumed = try await answer(second, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [mcpStatus("linear", state: "ready")]),
			subAgent("sub-2", "Writer", [mcpStatus("sentry", state: "rejected", error: "Use https.")]),
		])
		#expect(resumed["args"] == [])
		await eventually { session.subAgentMcpServers[0].servers.first?.state == .ready }
		#expect(session.subAgentMcpServers[0].serversNeedingAction.isEmpty)
		#expect(session.subAgentMcpServers[1].serversNeedingAction.map(\.name) == ["sentry"])
		#expect(session.mcpServersNeedingActionCount == 1)
		#expect(!session.hasUnfinishedSubAgentMcpServers)
		task.cancel()
	}

	@Test func subAgentStatusesSanitizeNestedAuthURLs() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [
				mcpStatus("good", state: "authenticating", authUrl: "https://login.example.com/good"),
				mcpStatus("insecure", state: "authenticating", authUrl: "http://login.example.com/insecure"),
				mcpStatus("scripted", state: "authenticating", authUrl: "javascript:alert(1)"),
				mcpStatus("hostless", state: "authenticating", authUrl: "https:///auth"),
			])
		])
		await eventually { session.subAgentMcpServers.count == 1 }
		let servers = session.subAgentMcpServers[0].servers
		#expect(servers.first { $0.name == "good" }?.authUrl == "https://login.example.com/good")
		#expect(servers.first { $0.name == "good" }?.signInURL != nil)
		#expect(servers.first { $0.name == "insecure" }?.authUrl == nil)
		#expect(servers.first { $0.name == "insecure" }?.signInURL == nil)
		#expect(servers.first { $0.name == "scripted" }?.authUrl == nil)
		#expect(servers.first { $0.name == "scripted" }?.signInURL == nil)
		#expect(servers.first { $0.name == "hostless" }?.authUrl == nil)
		#expect(servers.first { $0.name == "hostless" }?.signInURL == nil)
		task.cancel()
	}

	@Test func connectSubAgentMcpServerCallsTheRPCAndUpdatesItsRow() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [
				mcpStatus("broken", state: "failed", error: "Could not reach it."),
				mcpStatus("github", state: "ready"),
			])
		])
		await eventually { session.subAgentMcpServers.count == 1 }

		let connecting = Task {
			try await session.connectSubAgentMcpServer(agentId: "sub-1", name: "broken")
		}
		let call = try await answer(
			socket, "connectSubAgentMcpServer",
			with: mcpStatus("broken", state: "authenticating", authUrl: "https://login.example.com/broken")
		)
		let next = try await connecting.value
		#expect(call["args"] == [.string("sub-1"), .string("broken")])
		#expect(next.name == "broken")
		#expect(next.state == .authenticating)
		#expect(next.authUrl == "https://login.example.com/broken")
		let agent = try #require(session.subAgentMcpServers.first)
		#expect(agent.agentName == "Researcher")
		#expect(agent.servers.map(\.name) == ["broken", "github"])
		#expect(agent.servers.first?.state == .authenticating)
		#expect(agent.servers.first?.signInURL?.absoluteString == "https://login.example.com/broken")
		#expect(session.notice == nil)
		task.cancel()
	}

	@Test func connectSubAgentMcpServerSanitizesURLAndAppendsUnknownServerToKnownAgent() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [mcpStatus("broken", state: "failed")])
		])
		await eventually { session.subAgentMcpServers.count == 1 }

		let insecure = Task {
			try await session.connectSubAgentMcpServer(agentId: "sub-1", name: "broken")
		}
		_ = try await answer(
			socket, "connectSubAgentMcpServer", after: 0,
			with: mcpStatus("broken", state: "authenticating", authUrl: "http://login.example.com/broken")
		)
		let insecureStatus = try await insecure.value
		#expect(insecureStatus.authUrl == nil)
		#expect(insecureStatus.signInURL == nil)
		#expect(session.subAgentMcpServers[0].servers.first?.authUrl == nil)

		let added = Task {
			try await session.connectSubAgentMcpServer(agentId: "sub-1", name: "linear")
		}
		_ = try await answer(
			socket, "connectSubAgentMcpServer", after: 1,
			with: mcpStatus("linear", state: "authenticating", authUrl: "https://login.example.com/linear")
		)
		let addedStatus = try await added.value
		#expect(addedStatus.signInURL?.absoluteString == "https://login.example.com/linear")
		let agent = try #require(session.subAgentMcpServers.first)
		#expect(agent.agentName == "Researcher")
		#expect(agent.servers.map(\.name) == ["broken", "linear"])
		#expect(agent.servers.last?.authUrl == "https://login.example.com/linear")
		task.cancel()
	}

	@Test func aFailedSubAgentMcpConnectThrowsAndLeavesTheRowAlone() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [mcpStatus("github", state: "ready")])
		])
		await eventually { session.subAgentMcpServers.count == 1 }

		let connecting = Task {
			try await session.connectSubAgentMcpServer(agentId: "sub-1", name: "github")
		}
		_ = try await refuse(socket, "connectSubAgentMcpServer", error: "No MCP server named github")
		await #expect(throws: ChatError.call("No MCP server named github")) { try await connecting.value }
		#expect(session.notice == nil)
		#expect(session.subAgentMcpServers.first?.servers.first?.state == .ready)
		task.cancel()
	}

	@Test func aMalformedSubAgentConnectResponseThrowsAndLeavesTheRowAlone() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [mcpStatus("github", state: "failed")])
		])
		await eventually { session.subAgentMcpServers.count == 1 }

		let connecting = Task {
			try await session.connectSubAgentMcpServer(agentId: "sub-1", name: "github")
		}
		_ = try await answer(socket, "connectSubAgentMcpServer", with: ["name": "github"])
		do {
			_ = try await connecting.value
			Issue.record("a malformed connect response should throw")
		} catch {}
		#expect(session.subAgentMcpServers.first?.servers.first?.state == .failed)
		task.cancel()
	}

	@Test func failedOrMalformedSubAgentRefreshKeepsThePreviousRows() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [mcpStatus("github", state: "ready")])
		])
		await eventually { session.subAgentMcpServers.count == 1 }

		let failedRefresh = Task { await session.refreshSubAgentMcpServers() }
		_ = try await refuse(socket, "getSubAgentMcpStatus", after: 1, error: "Temporarily unavailable.")
		await failedRefresh.value
		#expect(session.subAgentMcpServers.count == 1)
		#expect(session.subAgentMcpServers.first?.servers.first?.state == .ready)

		let malformedRefresh = Task { await session.refreshSubAgentMcpServers() }
		_ = try await answer(socket, "getSubAgentMcpStatus", after: 2, with: [
			["agentId": "broken-row", "servers": []],
			subAgent("sub-2", "Writer", [mcpStatus("linear", state: "connecting")]),
		])
		await malformedRefresh.value
		#expect(session.subAgentMcpServers.count == 1)
		#expect(session.subAgentMcpServers.first?.agentId == "sub-2")
		#expect(session.subAgentMcpServers.first?.servers.first?.state == .connecting)
		#expect(session.hasUnfinishedSubAgentMcpServers)
		task.cancel()
	}

	@Test func countsOwnAndSubAgentServersTogether() async throws {
		let session = session()
		let (socket, task) = try await connected(session)
		_ = try await answer(socket, "getMcpStatus", with: [
			mcpStatus("own-auth", state: "authenticating", authUrl: "https://login.example.com/own"),
			mcpStatus("own-ready", state: "ready"),
		])
		_ = try await answer(socket, "getSubAgentMcpStatus", with: [
			subAgent("sub-1", "Researcher", [
				mcpStatus("sub-auth", state: "authenticating", authUrl: "https://login.example.com/sub"),
				mcpStatus("sub-ready", state: "ready"),
				mcpStatus("sub-rejected", state: "rejected", error: "Use https."),
			])
		])
		await eventually { session.mcpServers.count == 2 && session.subAgentMcpServers.count == 1 }
		#expect(session.mcpServersNeedingActionCount == 3)
		#expect(session.mcpServersNeedingAction.map(\.name) == ["own-auth"])
		#expect(session.subAgentMcpServers[0].serversNeedingAction.map(\.name) == ["sub-auth", "sub-rejected"])
		#expect(session.hasUnfinishedSubAgentMcpServers)
		task.cancel()
	}

	@Test func allReadySubAgentsReportZeroActionNeeded() throws {
		let decoded = try ChatSession.decode(
			SubAgentMcpStatus.self,
			from: subAgent("sub-1", "Researcher", [
				mcpStatus("github", state: "ready"),
				mcpStatus("linear", state: "ready"),
			])
		)
		#expect(decoded.serversNeedingAction.isEmpty)
		#expect(decoded.servers.allSatisfy { !$0.needsAction })
	}
}
