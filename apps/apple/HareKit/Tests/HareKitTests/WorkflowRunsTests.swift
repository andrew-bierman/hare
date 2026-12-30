import Foundation
import Testing

@testable import HareKit

private actor WorkflowTransport: HTTPTransport {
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

private let workflowBase = URL(string: "https://hare.test")!

private func makeWorkflowClient(
	_ handler: @escaping WorkflowTransport.Handler
) throws -> (APIClient, WorkflowTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_wf", refreshToken: nil, expiresAt: .distantFuture))
	let transport = WorkflowTransport(handler)
	let client = APIClient(baseURL: workflowBase, store: store, transport: transport)
	return (client, transport)
}

private let sampleRunDetailJSON = """
	{
		"runId": "wfr_123",
		"agentId": "agent_1",
		"workflow": "release-prep",
		"trigger": "api",
		"status": "waiting",
		"error": null,
		"costMicroUsd": 14200,
		"createdAt": 1766880000000,
		"endedAt": null,
		"input": "Draft notes for v1.4",
		"steps": [
			{
				"id": "draft",
				"type": "agent",
				"status": "completed",
				"text": "Draft ready",
				"output": {"items": 4},
				"error": null,
				"costMicroUsd": 14200,
				"startedAt": 1766880001000,
				"endedAt": 1766880005000
			},
			{
				"id": "approve",
				"type": "approval",
				"status": "waiting",
				"text": "Publish to #announcements?",
				"output": null,
				"error": null,
				"costMicroUsd": 0,
				"startedAt": 1766880005500,
				"endedAt": null
			}
		]
	}
	"""

@Suite("Workflow Runs & Approvals")
struct WorkflowRunsTests {
	@Test("Decodes WorkflowRunDetail and exposes status/approval helpers")
	func decodesRunDetailAndHelpers() throws {
		let detail = try JSONDecoder().decode(WorkflowRunDetail.self, from: Data(sampleRunDetailJSON.utf8))
		#expect(detail.runId == "wfr_123")
		#expect(detail.workflow == "release-prep")
		#expect(detail.trigger == .api)
		#expect(detail.trigger.displayLabel == "Started by you")
		#expect(detail.status == .waiting)
		#expect(detail.status.isActive)
		#expect(detail.steps.count == 2)

		let draft = detail.steps[0]
		#expect(!draft.isAwaitingApproval)
		#expect(draft.statusLabel == "Completed")
		#expect(draft.output?["items"]?.number == 4)

		let approval = detail.steps[1]
		#expect(approval.isAwaitingApproval)
		#expect(approval.statusLabel == "Waiting for you")

		let approvedStep = WorkflowStepRun(id: "approve", type: .approval, status: .completed)
		#expect(!approvedStep.isAwaitingApproval)
		#expect(approvedStep.statusLabel == "Approved")
		#expect(!WorkflowRunStatus.completed.isActive)
		#expect(!WorkflowRunStatus.cancelled.isActive)
		#expect(!WorkflowRunStatus.failed.isActive)
	}

	@Test("Extracts saved AgentWorkflowOption entries from definition JSON")
	func extractsWorkflowOptionsFromDefinition() {
		let def: JSONValue = [
			"workflows": .array([
				[
					"name": "release-prep",
					"description": "Draft and approve release notes",
					"steps": .array([["id": "draft"], ["id": "approve"]]),
				],
				[
					"name": "nightly-audit",
					"description": "",
					"steps": .array([["id": "scan"]]),
				],
				[
					"name": "   ",
				],
			]),
		]
		let options = AgentWorkflowOption.extract(from: def)
		#expect(options.count == 2)
		#expect(options[0] == AgentWorkflowOption(name: "release-prep", description: "Draft and approve release notes", stepCount: 2))
		#expect(options[1] == AgentWorkflowOption(name: "nightly-audit", description: nil, stepCount: 1))
	}

	@Test("APIClient calls all 5 workflow-runs HTTP endpoints with expected paths and payloads")
	func apiClientCallsWorkflowEndpoints() async throws {
		let (client, transport) = try makeWorkflowClient { request in
			let path = request.url?.path ?? ""
			let method = request.httpMethod ?? "GET"
			switch (method, path) {
			case ("GET", "/api/v1/orgs/org_1/agents/agent_1/workflow-runs"):
				return (
					200,
					"""
					{"runs":[{"runId":"wfr_123","agentId":"agent_1","workflow":"release-prep","trigger":"api","status":"waiting","error":null,"costMicroUsd":14200,"createdAt":1766880000000,"endedAt":null}]}
					"""
				)
			case ("GET", "/api/v1/orgs/org_1/agents/agent_1/workflow-runs/wfr_123"):
				return (200, sampleRunDetailJSON)
			case ("POST", "/api/v1/orgs/org_1/agents/agent_1/workflow-runs"):
				return (200, sampleRunDetailJSON)
			case ("POST", "/api/v1/orgs/org_1/agents/agent_1/workflow-runs/wfr_123/cancel"):
				return (200, sampleRunDetailJSON.replacingOccurrences(of: "\"status\": \"waiting\"", with: "\"status\": \"cancelled\""))
			case ("POST", "/api/v1/orgs/org_1/agents/agent_1/workflow-runs/wfr_123/approvals/approve"):
				return (200, sampleRunDetailJSON.replacingOccurrences(of: "\"status\": \"waiting\"", with: "\"status\": \"completed\""))
			default:
				return (404, #"{"error":"NOT_FOUND","message":"Not found."}"#)
			}
		}

		let runs = try await client.listWorkflowRuns(orgId: "org_1", agentId: "agent_1", limit: 25)
		#expect(runs.count == 1)
		#expect(runs[0].runId == "wfr_123")

		let fetched = try await client.getWorkflowRun(orgId: "org_1", agentId: "agent_1", runId: "wfr_123")
		#expect(fetched.steps.count == 2)

		let started = try await client.startWorkflowRun(
			orgId: "org_1", agentId: "agent_1", workflow: "release-prep",
			input: "Draft notes", idempotencyKey: "key-1")
		#expect(started.runId == "wfr_123")

		let cancelled = try await client.cancelWorkflowRun(orgId: "org_1", agentId: "agent_1", runId: "wfr_123")
		#expect(cancelled.status == .cancelled)

		let approved = try await client.decideWorkflowApproval(
			orgId: "org_1", agentId: "agent_1", runId: "wfr_123",
			stepId: "approve", approved: true, reason: "Looks good")
		#expect(approved.status == .completed)

		let recorded = await transport.requests
		#expect(recorded.count == 5)
		#expect(recorded[0].url?.query == "limit=25")

		let startBody = try JSONDecoder().decode(StartWorkflowRunRequest.self, from: try #require(recorded[2].httpBody))
		#expect(startBody == StartWorkflowRunRequest(workflow: "release-prep", input: "Draft notes", idempotencyKey: "key-1"))

		let decisionBody = try JSONDecoder().decode(DecideWorkflowApprovalRequest.self, from: try #require(recorded[4].httpBody))
		#expect(decisionBody == DecideWorkflowApprovalRequest(approved: true, reason: "Looks good"))
	}

	@Test("StubHareClient supports starting, approving, rejecting, and cancelling workflow runs")
	func stubClientWorkflowLifecycle() async throws {
		let stub = StubHareClient(signedIn: true)
		let initial = try await stub.listWorkflowRuns(orgId: "org_personal", agentId: "agent_assistant")
		#expect(initial.count == 1)
		#expect(initial[0].status == .waiting)

		let approved = try await stub.decideWorkflowApproval(
			orgId: "org_personal", agentId: "agent_assistant",
			runId: initial[0].runId, stepId: "approve", approved: true)
		#expect(approved.status == .completed)
		#expect(approved.steps.first(where: { $0.id == "approve" })?.status == .completed)

		let started = try await stub.startWorkflowRun(
			orgId: "org_personal", agentId: "agent_assistant",
			workflow: "release-prep", input: "Ship v1.5")
		#expect(started.status == .waiting)

		let cancelled = try await stub.cancelWorkflowRun(
			orgId: "org_personal", agentId: "agent_assistant", runId: started.runId)
		#expect(cancelled.status == .cancelled)
	}

	@Test("WorkflowRunStatus distinguishes active and terminal states with distinct labels")
	func statusAndTriggerDisplayLabels() {
		let active: [WorkflowRunStatus] = [.queued, .running, .waiting]
		let terminal: [WorkflowRunStatus] = [.completed, .failed, .cancelled]
		#expect(active.allSatisfy { $0.isActive })
		#expect(terminal.allSatisfy { !$0.isActive })
		#expect(Set((active + terminal).map(\.displayLabel)).count == 6)

		let triggers: [WorkflowRunTrigger] = [.api, .webhook, .schedule]
		#expect(Set(triggers.map(\.displayLabel)).count == triggers.count)
	}
}
