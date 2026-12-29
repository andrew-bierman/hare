import Foundation
import Testing

@testable import HareKit

private actor McpSecretsTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) async throws -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = try await respond(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}

	private func respond(_ request: URLRequest) async throws -> (Int, String) {
		requests.append(request)
		return try await handler(request)
	}
}

private let secretsBase = URL(string: "https://hare.test")!
private let configuredStatusJSON = #"{"configured":true,"headerName":"Authorization","updatedAt":"2026-12-28T00:00:00.000Z"}"#
private let unconfiguredStatusJSON = #"{"configured":false,"headerName":null,"updatedAt":null}"#

private func makeSecretsClient(
	_ handler: @escaping McpSecretsTransport.Handler
) throws -> (APIClient, McpSecretsTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_secrets", refreshToken: nil, expiresAt: .distantFuture))
	let transport = McpSecretsTransport(handler)
	let client = APIClient(baseURL: secretsBase, store: store, transport: transport)
	return (client, transport)
}

struct McpSecretsTests {
	// MARK: - DTOs and validation

	@Test func statusDecodesConfiguredAndUnconfigured() throws {
		let configured = try JSONDecoder().decode(
			McpServerSecretStatus.self, from: Data(configuredStatusJSON.utf8))
		#expect(configured.configured)
		#expect(configured.headerName == "Authorization")
		#expect(configured.updatedAt == "2026-12-28T00:00:00.000Z")

		let unconfigured = try JSONDecoder().decode(
			McpServerSecretStatus.self, from: Data(unconfiguredStatusJSON.utf8))
		#expect(!unconfigured.configured)
		#expect(unconfigured.headerName == nil)
		#expect(unconfigured.updatedAt == nil)
	}

	@Test func secretInputEncodesTheContractAndRedactsItsDescription() throws {
		let input = McpServerSecretInput(headerName: "X-Api-Key", secret: "shh-super-secret")
		let encoded = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(input))
		#expect(encoded == ["headerName": "X-Api-Key", "secret": "shh-super-secret"])
		#expect(String(describing: input) == "McpServerSecretInput(headerName: X-Api-Key, secret: [redacted])")
		#expect(!String(reflecting: input).contains("shh-super-secret"))
	}

	@Test func validationMatchesCoreHeaderAndSecretRules() {
		#expect(McpHeaderSecretRules.problems(headerName: "Authorization", secret: "token").isValid)
		#expect(McpHeaderSecretRules.problems(headerName: "X-Api-Key", secret: "token").isValid)
		#expect(McpHeaderSecretRules.problems(headerName: "!#$%&'*+-.^_`|~09AZaz", secret: "token").isValid)
		#expect(McpHeaderSecretRules.problems(headerName: "Bearer token", secret: "token").headerName != nil)
		#expect(McpHeaderSecretRules.problems(headerName: "  ", secret: "token").headerName == "Enter a header name.")
		#expect(
			McpHeaderSecretRules.problems(
				headerName: String(repeating: "a", count: McpHeaderSecretRules.headerNameMaxLength + 1),
				secret: "token"
			).headerName == "Header name must be 256 characters or fewer."
		)
		#expect(
			McpHeaderSecretRules.problems(
				headerName: String(repeating: "a", count: McpHeaderSecretRules.headerNameMaxLength),
				secret: "token"
			).isValid
		)
		#expect(
			McpHeaderSecretRules.problems(headerName: "Authorization", secret: "").secret
				== "Enter the secret value."
		)
		#expect(
			McpHeaderSecretRules.problems(headerName: "Authorization", secret: "line1\nline2").secret
				== "The secret must be a single line."
		)
		#expect(
			McpHeaderSecretRules.problems(headerName: "Authorization", secret: "line1\rline2").secret
				== "The secret must be a single line."
		)
		#expect(McpHeaderSecretRules.problems(headerName: "Authorization", secret: " value ").isValid)
	}

	@Test func errorMessagesRedactSubmittedSecrets() {
		#expect(
			McpHeaderSecretRules.redact("Token abc123 rejected for abc123.", secret: "abc123")
				== "Token [redacted] rejected for [redacted]."
		)
		#expect(McpHeaderSecretRules.redact("No secret here.", secret: "") == "No secret here.")
	}

	// MARK: - APIClient requests

	@Test func getStatusSendsEncodedServerNameAndDecodesStatus() async throws {
		let (client, transport) = try makeSecretsClient { _ in (200, configuredStatusJSON) }
		let status = try await client.getMcpServerSecretStatus(
			orgId: "org_1", agentId: "agent_1", serverName: "team/server name")

		#expect(
			status
				== McpServerSecretStatus(
					configured: true,
					headerName: "Authorization",
					updatedAt: "2026-12-28T00:00:00.000Z"
				)
		)
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "GET")
		#expect(
			request.url?.absoluteString
				== "https://hare.test/api/v1/orgs/org_1/agents/agent_1/mcp-servers/team%2Fserver%20name/secret"
		)
		#expect(request.httpBody == nil)
		#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_secrets")
		#expect(request.value(forHTTPHeaderField: "Accept") == "application/json")
		#expect(request.value(forHTTPHeaderField: "Content-Type") == nil)
	}

	@Test func putSecretSendsContractBodyAndDecodesStatus() async throws {
		let (client, transport) = try makeSecretsClient { _ in (200, configuredStatusJSON) }
		let input = McpServerSecretInput(headerName: "Authorization", secret: "shh-super-secret")
		let status = try await client.setMcpServerSecret(
			orgId: "org_1", agentId: "agent_1", serverName: "team/linear", input: input)

		#expect(status.configured)
		#expect(status.headerName == "Authorization")
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "PUT")
		#expect(
			request.url?.absoluteString
				== "https://hare.test/api/v1/orgs/org_1/agents/agent_1/mcp-servers/team%2Flinear/secret"
		)
		#expect(request.url?.absoluteString.contains("shh-super-secret") == false)
		#expect(request.value(forHTTPHeaderField: "Content-Type") == "application/json")
		let data = try #require(request.httpBody)
		let body = try JSONDecoder().decode(JSONValue.self, from: data)
		#expect(body == ["headerName": "Authorization", "secret": "shh-super-secret"])
	}

	@Test func clearSecretSendsDeleteWithoutBodyAndDecodesStatus() async throws {
		let (client, transport) = try makeSecretsClient { _ in (200, unconfiguredStatusJSON) }
		let status = try await client.clearMcpServerSecret(
			orgId: "org_1", agentId: "agent_1", serverName: "team/linear name")

		#expect(!status.configured)
		#expect(status.headerName == nil)
		#expect(status.updatedAt == nil)
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "DELETE")
		#expect(
			request.url?.absoluteString
				== "https://hare.test/api/v1/orgs/org_1/agents/agent_1/mcp-servers/team%2Flinear%20name/secret"
		)
		#expect(request.httpBody == nil)
		#expect(request.value(forHTTPHeaderField: "Content-Type") == nil)
	}

	@Test func secretRequestErrorsSurfaceHaresMessage() async throws {
		let (client, _) = try makeSecretsClient { request in
			switch request.httpMethod {
			case "GET":
				return (404, #"{"error":"NOT_FOUND","message":"Agent not found."}"#)
			case "PUT":
				return (400, #"{"error":"BAD_REQUEST","message":"Invalid HTTP header name."}"#)
			case "DELETE":
				return (
					403,
					#"{"error":"FORBIDDEN","message":"Only organization owners and admins can manage MCP header secrets."}"#
				)
			default:
				return (405, #"{"error":"METHOD_NOT_ALLOWED","message":"Method not allowed."}"#)
			}
		}

		await #expect(throws: APIError.server(status: 404, error: "NOT_FOUND", message: "Agent not found.")) {
			try await client.getMcpServerSecretStatus(
				orgId: "org_1", agentId: "agent_1", serverName: "linear")
		}
		await #expect(
			throws: APIError.server(status: 400, error: "BAD_REQUEST", message: "Invalid HTTP header name.")
		) {
			try await client.setMcpServerSecret(
				orgId: "org_1",
				agentId: "agent_1",
				serverName: "linear",
				input: McpServerSecretInput(headerName: "Bad Header", secret: "token")
			)
		}
		await #expect(
			throws: APIError.server(
				status: 403,
				error: "FORBIDDEN",
				message: "Only organization owners and admins can manage MCP header secrets."
			)
		) {
			try await client.clearMcpServerSecret(
				orgId: "org_1", agentId: "agent_1", serverName: "linear")
		}
	}

	@Test func transportErrorsPropagateWithoutDecoding() async throws {
		let (client, _) = try makeSecretsClient { _ in throw URLError(.notConnectedToInternet) }
		await #expect(throws: URLError.self) {
			try await client.getMcpServerSecretStatus(
				orgId: "org_1", agentId: "agent_1", serverName: "linear")
		}
	}

	@Test func carriageReturnInSecretIsRejected() {
		let problems = McpHeaderSecretRules.problems(headerName: "Authorization", secret: "tok\ren")
		#expect(!problems.isValid)
		#expect(problems.secret == "The secret must be a single line.")
	}
}
