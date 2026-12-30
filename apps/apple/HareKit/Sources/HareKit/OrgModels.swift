import Foundation

// MARK: - Members & Invitations

/// A member of an organization (`GET /api/v1/orgs/:orgId/members`).
public struct OrgMember: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let userId: String
	public let role: OrgRole
	public let name: String
	public let email: String
	public let image: String?

	public init(id: String, userId: String, role: OrgRole, name: String, email: String, image: String? = nil) {
		self.id = id
		self.userId = userId
		self.role = role
		self.name = name
		self.email = email
		self.image = image
	}
}

/// A pending invitation link for an organization.
public struct OrgInvitation: Identifiable, Hashable, Codable, Sendable {
	public let id: String
	public let role: OrgRole
	public let expiresAt: String

	public init(id: String, role: OrgRole, expiresAt: String) {
		self.id = id
		self.role = role
		self.expiresAt = expiresAt
	}
}

/// `GET /api/v1/orgs/:orgId/members`.
public struct MembersAndInvitesResponse: Codable, Hashable, Sendable {
	public let role: OrgRole
	public let organizationId: String
	public let members: [OrgMember]
	public let invitations: [OrgInvitation]

	public init(
		role: OrgRole,
		organizationId: String,
		members: [OrgMember],
		invitations: [OrgInvitation]
	) {
		self.role = role
		self.organizationId = organizationId
		self.members = members
		self.invitations = invitations
	}
}

/// `POST /api/v1/orgs/:orgId/invites`.
public struct CreatedInviteResponse: Codable, Hashable, Sendable {
	public let id: String
	public let organizationId: String
	public let role: OrgRole
	public let status: String
	public let expiresAt: String

	public init(id: String, organizationId: String, role: OrgRole, status: String, expiresAt: String) {
		self.id = id
		self.organizationId = organizationId
		self.role = role
		self.status = status
		self.expiresAt = expiresAt
	}
}

/// `DELETE /api/v1/orgs/:orgId/invites/:invitationId`.
public struct RevokedInviteResponse: Codable, Hashable, Sendable {
	public let id: String
	public let status: String

	public init(id: String, status: String) {
		self.id = id
		self.status = status
	}
}

// MARK: - People Actions & Role Labels

public extension OrgRole {
	/// How an org role is shown to people. Better Auth's `admin` role is called Manager here so it is
	/// not confused with Hare's platform super admin (matching `roleLabel` on the web).
	var memberLabel: String {
		switch self {
		case .owner: "Owner"
		case .admin: "Manager"
		case .member: "Member"
		}
	}

	/// Roles a viewer with this role may assign to another member, before filtering out the member's
	/// current role. Mirrors `memberActions` in `apps/web/src/lib/member-queries.ts`.
	static func assignableBy(viewer: OrgRole) -> [OrgRole] {
		switch viewer {
		case .owner: [.owner, .admin, .member]
		case .admin: [.admin, .member]
		case .member: []
		}
	}
}

/// What the viewer may do to a member, or to their own membership.
public enum MemberLeaveOption: String, Hashable, Sendable {
	case no
	case yes
	case onlyOwner = "only-owner"
}

public struct MemberActionRules: Hashable, Sendable {
	/// Roles offered for this member, excluding their current role.
	public let roles: [OrgRole]
	public let canRemove: Bool
	public let leave: MemberLeaveOption

	public init(roles: [OrgRole], canRemove: Bool, leave: MemberLeaveOption) {
		self.roles = roles
		self.canRemove = canRemove
		self.leave = leave
	}

	/// Mirrors `memberActions` from the web: owners manage everyone and assign any role; managers
	/// manage non-owners and assign Manager/Member; members cannot manage anyone. Only a sole owner
	/// cannot leave.
	public static func actions(
		viewer: OrgMember, member: OrgMember, members: [OrgMember]
	) -> MemberActionRules {
		actions(viewerUserID: viewer.userId, viewerRole: viewer.role, member: member, members: members)
	}

	public static func actions(
		viewerUserID: String, viewerRole: OrgRole, member: OrgMember, members: [OrgMember]
	) -> MemberActionRules {
		if member.userId == viewerUserID {
			let onlyOwner = member.role == .owner && members.filter { $0.role == .owner }.count == 1
			return MemberActionRules(roles: [], canRemove: false, leave: onlyOwner ? .onlyOwner : .yes)
		}
		let manages = viewerRole == .owner || (viewerRole == .admin && member.role != .owner)
		let offered = OrgRole.assignableBy(viewer: viewerRole)
		return MemberActionRules(
			roles: manages ? offered.filter { $0 != member.role } : [],
			canRemove: manages,
			leave: .no
		)
	}
}

/// `PATCH /api/v1/orgs/:orgId/members/:memberId`.
public struct UpdatedMemberRoleResponse: Codable, Hashable, Sendable {
	public let id: String
	public let role: OrgRole

	public init(id: String, role: OrgRole) {
		self.id = id
		self.role = role
	}
}

/// `DELETE /api/v1/orgs/:orgId/members/:memberId`.
public struct RemovedMemberResponse: Codable, Hashable, Sendable {
	public let id: String

	public init(id: String) {
		self.id = id
	}
}

/// `POST /api/v1/orgs/:orgId/leave`.
public struct LeaveOrganizationResponse: Codable, Hashable, Sendable {
	public let organizationId: String

	public init(organizationId: String) {
		self.organizationId = organizationId
	}
}

struct ChangeMemberRoleBody: Encodable, Sendable {
	let role: OrgRole
}
