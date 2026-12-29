import Foundation
import Testing

@testable import HareKit

private actor PeopleFakeTransport: HTTPTransport {
	typealias Handler = @Sendable (URLRequest) -> (Int, String)
	private let handler: Handler
	private(set) var requests: [URLRequest] = []

	init(_ handler: @escaping Handler) {
		self.handler = handler
	}

	nonisolated func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
		let (status, body) = await record(request)
		let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
		return (Data(body.utf8), response)
	}

	private func record(_ request: URLRequest) -> (Int, String) {
		requests.append(request)
		return handler(request)
	}
}

private let peopleBase = URL(string: "https://hare.test")!

private func makePeopleClient(
	handler: @escaping PeopleFakeTransport.Handler
) throws -> (APIClient, PeopleFakeTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_people", refreshToken: nil, expiresAt: .distantFuture))
	let transport = PeopleFakeTransport(handler)
	let client = APIClient(baseURL: peopleBase, store: store, transport: transport)
	return (client, transport)
}

private func member(
	_ id: String, userId: String, role: OrgRole
) -> OrgMember {
	OrgMember(id: id, userId: userId, role: role, name: id, email: "\(id)@example.com")
}

struct PeopleTests {
	// MARK: - Canonical connect token

	@Test func connectTokenUsesCanonicalAgentEndpointWithoutOrg() async throws {
		let (client, transport) = try makePeopleClient { _ in
			(200, #"{"token":"ct","agent":"hare-chat","name":"a1.u1"}"#)
		}
		let token = try await client.connectToken(orgId: "org_1", agentId: "a1")
		#expect(token.token == "ct")
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "POST")
		#expect(request.url?.path == "/api/v1/agents/a1/connect-token")
		#expect(request.url?.path.contains("org_1") == false)
	}

	// MARK: - Role labels and action rules

	@Test func adminRoleFormatsAsManager() {
		#expect(OrgRole.admin.memberLabel == "Manager")
		#expect(OrgRole.owner.memberLabel == "Owner")
		#expect(OrgRole.member.memberLabel == "Member")
	}

	@Test func ownersManageEveryoneAndAssignEveryRoleExceptTheCurrentOne() {
		let viewer = member("m1", userId: "u1", role: .owner)
		let target = member("m2", userId: "u2", role: .member)
		let owner = member("m3", userId: "u3", role: .owner)
		let all = [viewer, target, owner]

		let targetActions = MemberActionRules.actions(viewer: viewer, member: target, members: all)
		#expect(targetActions.roles == [.owner, .admin])
		#expect(targetActions.canRemove)
		#expect(targetActions.leave == .no)

		let ownerActions = MemberActionRules.actions(viewer: viewer, member: owner, members: all)
		#expect(ownerActions.roles == [.admin, .member])
		#expect(ownerActions.canRemove)
	}

	@Test func managersManageNonOwnersButCannotAssignOwnerOrTouchOwners() {
		let viewer = member("m1", userId: "u1", role: .admin)
		let target = member("m2", userId: "u2", role: .member)
		let owner = member("m3", userId: "u3", role: .owner)
		let all = [viewer, target, owner]

		let targetActions = MemberActionRules.actions(viewer: viewer, member: target, members: all)
		#expect(targetActions.roles == [.admin])
		#expect(targetActions.canRemove)

		let ownerActions = MemberActionRules.actions(viewer: viewer, member: owner, members: all)
		#expect(ownerActions.roles.isEmpty)
		#expect(ownerActions.canRemove == false)
	}

	@Test func membersManageNobodyAndSelfActionsOnlyAllowLeaving() {
		let viewer = member("m1", userId: "u1", role: .member)
		let target = member("m2", userId: "u2", role: .member)
		let actions = MemberActionRules.actions(viewer: viewer, member: target, members: [viewer, target])
		#expect(actions.roles.isEmpty)
		#expect(actions.canRemove == false)

		let selfActions = MemberActionRules.actions(viewer: viewer, member: viewer, members: [viewer, target])
		#expect(selfActions.roles.isEmpty)
		#expect(selfActions.canRemove == false)
		#expect(selfActions.leave == .yes)
	}

	@Test func soleOwnerCannotLeaveButAManagerOrMemberCan() {
		let owner = member("m1", userId: "u1", role: .owner)
		let manager = member("m2", userId: "u2", role: .admin)

		let soleOwner = MemberActionRules.actions(
			viewer: owner, member: owner, members: [owner, manager])
		#expect(soleOwner.leave == .onlyOwner)

		let sharedOwner = MemberActionRules.actions(
			viewer: owner, member: owner, members: [owner, manager, member("m3", userId: "u3", role: .owner)])
		#expect(sharedOwner.leave == .yes)

		let managerLeave = MemberActionRules.actions(
			viewer: manager, member: manager, members: [owner, manager])
		#expect(managerLeave.leave == .yes)
	}

	// MARK: - Typed People requests

	@Test func changeMemberRolePatchesMemberWithRoleBody() async throws {
		let (client, transport) = try makePeopleClient { _ in
			(200, #"{"id":"mem_2","role":"admin"}"#)
		}
		let response = try await client.changeMemberRole(
			orgId: "org_1", memberId: "mem_2", role: .admin)
		#expect(response == UpdatedMemberRoleResponse(id: "mem_2", role: .admin))
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "PATCH")
		#expect(request.url?.path == "/api/v1/orgs/org_1/members/mem_2")
		#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_people")
		let body = String(decoding: request.httpBody ?? Data(), as: UTF8.self)
		#expect(JSONValue.parse(body) == ["role": "admin"])
	}

	@Test func removeMemberDeletesMember() async throws {
		let (client, transport) = try makePeopleClient { _ in
			(200, #"{"id":"mem_2"}"#)
		}
		let response = try await client.removeMember(orgId: "org_1", memberId: "mem_2")
		#expect(response == RemovedMemberResponse(id: "mem_2"))
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "DELETE")
		#expect(request.url?.path == "/api/v1/orgs/org_1/members/mem_2")
	}

	@Test func removeMemberMapsOnlyOwnerError() async throws {
		let (client, _) = try makePeopleClient { _ in
			(403, #"{"error":"YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER","message":"You cannot remove the only owner."}"#)
		}
		do {
			_ = try await client.removeMember(orgId: "org_1", memberId: "mem_owner")
			Issue.record("Expected the only-owner error to be mapped")
		} catch let error as APIError {
			#expect(error == APIError.server(
				status: 403,
				error: "YOU_CANNOT_LEAVE_THE_ORGANIZATION_AS_THE_ONLY_OWNER",
				message: "Only another owner can remove an owner."))
		}
	}

	@Test func leaveOrganizationPostsToOrgLeave() async throws {
		let (client, transport) = try makePeopleClient { _ in
			(200, #"{"organizationId":"org_1"}"#)
		}
		let response = try await client.leaveOrganization(orgId: "org_1")
		#expect(response == LeaveOrganizationResponse(organizationId: "org_1"))
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "POST")
		#expect(request.url?.path == "/api/v1/orgs/org_1/leave")
	}

	// MARK: - AppModel

	@Test @MainActor func appModelChangesRoleRemovesMemberAndLeavesOrg() async throws {
		let client = StubHareClient()
		let model = AppModel(client: client)
		await model.signIn(using: { _, _ in throw CancellationError() })
		await model.loadMembers()

		#expect(model.membersData?.members.first { $0.id == "mem_grace" }?.role == .admin)
		try await model.changeMemberRole(memberID: "mem_grace", role: .member)
		#expect(model.membersData?.members.first { $0.id == "mem_grace" }?.role == .member)
		#expect(model.errorMessage == nil)

		try await model.removeMember(memberID: "mem_grace")
		#expect(model.membersData?.members.map(\.id) == ["mem_ada"])

		#expect(model.orgs.map(\.id) == ["org_personal", "org_team"])
		try await model.leaveOrganization()
		#expect(model.orgs.map(\.id) == ["org_team"])
		#expect(model.selectedOrgID == "org_team")
	}

	@Test func membersCannotManageOthersAndCanLeaveSelf() {
		let viewer = member("m1", userId: "u1", role: .member)
		let owner = member("m2", userId: "u2", role: .owner)
		let all = [viewer, owner]

		let selfActions = MemberActionRules.actions(viewer: viewer, member: viewer, members: all)
		#expect(selfActions.roles.isEmpty)
		#expect(!selfActions.canRemove)
		#expect(selfActions.leave == .yes)

		let ownerActions = MemberActionRules.actions(viewer: viewer, member: owner, members: all)
		#expect(ownerActions.roles.isEmpty)
		#expect(!ownerActions.canRemove)
		#expect(ownerActions.leave == .no)
	}
}
