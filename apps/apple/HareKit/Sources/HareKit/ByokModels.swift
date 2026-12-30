import Foundation

// MARK: - BYOK Provider Keys

/// Masked metadata for an org's BYOK provider key (`GET /api/v1/orgs/:orgId/provider-keys`).
public struct OrgProviderKey: Identifiable, Hashable, Codable, Sendable {
	public enum Status: String, Codable, Sendable {
		case active
		case revoked
	}

	public let id: String
	public let organizationId: String
	public let provider: String
	public let last4: String
	public let gatewayId: String?
	public let baseUrl: String?
	public let status: Status
	public let verifiedAt: String?
	public let rotatedAt: String?
	public let createdBy: String?
	public let createdAt: String
	public let updatedAt: String

	public init(
		id: String,
		organizationId: String,
		provider: String,
		last4: String,
		gatewayId: String? = nil,
		baseUrl: String? = nil,
		status: Status = .active,
		verifiedAt: String? = nil,
		rotatedAt: String? = nil,
		createdBy: String? = nil,
		createdAt: String = "2026-12-26T00:00:00.000Z",
		updatedAt: String = "2026-12-26T00:00:00.000Z"
	) {
		self.id = id
		self.organizationId = organizationId
		self.provider = provider
		self.last4 = last4
		self.gatewayId = gatewayId
		self.baseUrl = baseUrl
		self.status = status
		self.verifiedAt = verifiedAt
		self.rotatedAt = rotatedAt
		self.createdBy = createdBy
		self.createdAt = createdAt
		self.updatedAt = updatedAt
	}
}

/// Request body for adding, rotating, or checking a BYOK provider key.
public struct OrgProviderKeyInput: Encodable, Hashable, Sendable {
	public let apiKey: String?
	public let gatewayToken: String?
	public let gatewayId: String?
	public let baseUrl: String?

	public init(
		apiKey: String? = nil,
		gatewayToken: String? = nil,
		gatewayId: String? = nil,
		baseUrl: String? = nil
	) {
		self.apiKey = Self.trimmedOrNil(apiKey)
		self.gatewayToken = Self.trimmedOrNil(gatewayToken)
		self.gatewayId = Self.trimmedOrNil(gatewayId)
		self.baseUrl = Self.trimmedOrNil(baseUrl)
	}

	private static func trimmedOrNil(_ value: String?) -> String? {
		guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
			return nil
		}
		return trimmed
	}

	/// Redacts any secret values from an error message before showing it in the UI.
	public func redact(_ message: String) -> String {
		[apiKey, gatewayToken].compactMap { $0 }.reduce(message) { text, secret in
			text.replacingOccurrences(of: secret, with: "[redacted]")
		}
	}
}

/// `POST /api/v1/orgs/:orgId/provider-keys/:provider/test` or `.../check`.
public struct TestOrgProviderKeyResult: Codable, Hashable, Sendable {
	public let ok: Bool
	public let reason: String?
	public let detail: String?

	public init(ok: Bool, reason: String? = nil, detail: String? = nil) {
		self.ok = ok
		self.reason = reason
		self.detail = detail
	}
}

/// `GET /api/v1/orgs/:orgId/provider-keys/:provider/models`.
public struct OrgProviderModelsResponse: Codable, Hashable, Sendable {
	public struct ProviderModel: Identifiable, Hashable, Codable, Sendable {
		public let id: String
		public let label: String

		public init(id: String, label: String) {
			self.id = id
			self.label = label
		}
	}

	public let models: [ProviderModel]
	public let detail: String?

	public init(models: [ProviderModel], detail: String? = nil) {
		self.models = models
		self.detail = detail
	}
}

/// `DELETE /api/v1/orgs/:orgId/provider-keys/:provider`.
public struct DeleteOrgProviderKeyResponse: Codable, Hashable, Sendable {
	public let provider: String
	public let deleted: Bool

	public init(provider: String, deleted: Bool) {
		self.provider = provider
		self.deleted = deleted
	}
}

// MARK: - BYOK Key Form

public enum ByokKeyKind: String, CaseIterable, Hashable, Sendable {
	case cloudflare
	case provider
}

public struct ByokGatewayPreset: Identifiable, Hashable, Sendable {
	public let label: String
	public let provider: String
	public let baseUrl: String

	public var id: String { provider }

	public init(label: String, provider: String, baseUrl: String) {
		self.label = label
		self.provider = provider
		self.baseUrl = baseUrl
	}
}

public struct CloudflareGatewayInfo: Hashable, Sendable {
	public let accountId: String
	public let gatewayId: String
	/// True for the unified `/compat` endpoint, whose models are named `<provider>/<model>`.
	public let unified: Bool

	public init(accountId: String, gatewayId: String, unified: Bool) {
		self.accountId = accountId
		self.gatewayId = gatewayId
		self.unified = unified
	}
}

public enum ByokCatalog {
	/// Vendors with an API of their own: a key for one needs no base URL.
	public static let vendors = ["google", "minimax", "anthropic", "openai"]
	public static let cloudflareProvider = "cfgateway"
	public static let defaultCloudflareGatewayId = "default"
	public static let providerNameMax = 64

	/// Gateways customers run or pay for themselves, matching the web BYOK form.
	public static let gatewayPresets: [ByokGatewayPreset] = [
		ByokGatewayPreset(
			label: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1"),
		ByokGatewayPreset(
			label: "LiteLLM", provider: "litellm", baseUrl: "https://<your-litellm-host>/v1"),
	]

	public static func isVendor(_ provider: String) -> Bool {
		vendors.contains(provider)
	}

	/// `base`, or `base-2`, `base-3`… when that name is taken, so a second gateway of the same kind
	/// can be added beside the first instead of replacing its key.
	public static func freeProviderName(_ base: String, existing: [String]) -> String {
		if !existing.contains(base) { return base }
		var next = 2
		while existing.contains("\(base)-\(next)") { next += 1 }
		return "\(base)-\(next)"
	}

	/// Why a name cannot be saved as a BYOK provider, or nil. Mirrors `byokProviderNameProblem` in
	/// `packages/definition/src/sampling.ts`.
	public static func providerNameProblem(_ name: String) -> String? {
		if name.isEmpty { return "Enter a provider name." }
		if name.count > providerNameMax {
			return "Provider name must be \(providerNameMax) characters or fewer."
		}
		if name.range(of: "^[a-z0-9][a-z0-9_.-]*$", options: .regularExpression) == nil {
			return "Use lowercase letters, digits, dots, dashes or underscores: model IDs start with this name."
		}
		if name == "dynamic" { return "\"dynamic\" is reserved. Choose another name." }
		if name.hasPrefix("custom-") {
			let rest = String(name.dropFirst("custom-".count))
			return "Save it as \"\(rest.isEmpty ? "name" : rest)\": the custom- prefix belongs to the model ID."
		}
		return nil
	}

	public static func cloudflareAccountIdProblem(_ accountId: String) -> String? {
		if accountId.isEmpty { return "Enter your Cloudflare account ID." }
		let valid = accountId.range(of: "^[a-f0-9]{32}$", options: [.regularExpression, .caseInsensitive]) != nil
		return valid ? nil : "An account ID is 32 letters and digits (0-9, a-f)."
	}

	public static func cloudflareGatewayIdProblem(_ gatewayId: String) -> String? {
		if gatewayId.isEmpty { return "Enter your gateway ID." }
		let valid = gatewayId.range(of: "^[A-Za-z0-9_-]{1,64}$", options: .regularExpression) != nil
		return valid ? nil : "A gateway ID is up to 64 letters, digits, dashes or underscores."
	}

	/// The base URL of a gateway's unified endpoint, which reaches every provider the gateway supports.
	public static func cloudflareGatewayBaseUrl(accountId: String, gatewayId: String) -> String {
		"https://gateway.ai.cloudflare.com/v1/\(accountId)/\(gatewayId)/compat"
	}

	/// Reads the account and gateway IDs out of a Cloudflare AI Gateway base URL, or nil. Mirrors
	/// `parseCloudflareGatewayUrl` in `packages/definition/src/cloudflare-gateway.ts`.
	public static func parseCloudflareGatewayUrl(_ baseUrl: String?) -> CloudflareGatewayInfo? {
		guard let raw = baseUrl?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty,
			let components = URLComponents(string: raw),
			components.scheme?.lowercased() == "https",
			components.host?.lowercased() == "gateway.ai.cloudflare.com",
			components.port == nil
		else { return nil }
		let parts = components.path.split(separator: "/").map(String.init)
		guard parts.count >= 3, parts[0] == "v1", !parts[1].isEmpty, !parts[2].isEmpty else { return nil }
		return CloudflareGatewayInfo(
			accountId: parts[1], gatewayId: parts[2], unified: parts.count >= 4 && parts[3] == "compat")
	}
}

/// A filled-in BYOK key form, mirroring `ByokKeyFormState` on the web.
public struct ByokKeyForm: Hashable, Sendable {
	public var kind: ByokKeyKind
	public var provider: String
	public var apiKey: String
	/// `cloudflare` only.
	public var accountId: String
	public var cloudflareGatewayId: String
	public var gatewayToken: String
	/// `provider` only: a gateway on the deployment's account, and the endpoint requests go to.
	public var gatewayId: String
	public var baseUrl: String

	public init(
		kind: ByokKeyKind = .provider,
		provider: String = "",
		apiKey: String = "",
		accountId: String = "",
		cloudflareGatewayId: String = "",
		gatewayToken: String = "",
		gatewayId: String = "",
		baseUrl: String = ""
	) {
		self.kind = kind
		self.provider = provider
		self.apiKey = apiKey
		self.accountId = accountId
		self.cloudflareGatewayId = cloudflareGatewayId
		self.gatewayToken = gatewayToken
		self.gatewayId = gatewayId
		self.baseUrl = baseUrl
	}

	public static func initial(kind: ByokKeyKind = .provider) -> ByokKeyForm {
		ByokKeyForm(kind: kind)
	}

	/// An empty form for a new Cloudflare AI Gateway, under a name that is still free.
	public static func cloudflare(existingProviders: [String] = []) -> ByokKeyForm {
		ByokKeyForm(
			kind: .cloudflare,
			provider: ByokCatalog.freeProviderName(
				ByokCatalog.cloudflareProvider, existing: existingProviders),
			cloudflareGatewayId: ByokCatalog.defaultCloudflareGatewayId
		)
	}

	/// The form that rotates a saved key. Only a unified Cloudflare gateway (such as `/compat`) opens
	/// in the Cloudflare flow; a gateway saved with a single provider path keeps its base URL.
	public static func rotate(_ key: OrgProviderKey) -> ByokKeyForm {
		if let gateway = ByokCatalog.parseCloudflareGatewayUrl(key.baseUrl), gateway.unified {
			return ByokKeyForm(
				kind: .cloudflare,
				provider: key.provider,
				accountId: gateway.accountId,
				cloudflareGatewayId: gateway.gatewayId
			)
		}
		return ByokKeyForm(
			kind: .provider,
			provider: key.provider,
			gatewayId: key.gatewayId ?? "",
			baseUrl: key.baseUrl ?? ""
		)
	}

	public static func rotate(key: OrgProviderKey) -> ByokKeyForm {
		rotate(key)
	}
}

public struct ByokKeyProblems: Hashable, Sendable {
	public var provider: String?
	public var apiKey: String?
	public var accountId: String?
	public var cloudflareGatewayId: String?
	public var gatewayToken: String?
	public var gatewayId: String?
	public var baseUrl: String?

	public static let none = ByokKeyProblems()

	public init(
		provider: String? = nil,
		apiKey: String? = nil,
		accountId: String? = nil,
		cloudflareGatewayId: String? = nil,
		gatewayToken: String? = nil,
		gatewayId: String? = nil,
		baseUrl: String? = nil
	) {
		self.provider = provider
		self.apiKey = apiKey
		self.accountId = accountId
		self.cloudflareGatewayId = cloudflareGatewayId
		self.gatewayToken = gatewayToken
		self.gatewayId = gatewayId
		self.baseUrl = baseUrl
	}

	/// The fields in the order the web form shows them.
	public var first: String? {
		[provider, apiKey, accountId, cloudflareGatewayId, gatewayToken, gatewayId, baseUrl]
			.compactMap { $0 }.first
	}

	public var isEmpty: Bool { first == nil }
}

public struct ByokKeySubmission: Hashable, Sendable {
	public let provider: String
	public let input: OrgProviderKeyInput

	public init(provider: String, input: OrgProviderKeyInput) {
		self.provider = provider
		self.input = input
	}
}

public extension ByokKeyForm {
	/// Why the form cannot be saved or tested, field by field. Mirrors `byokKeyProblems` on the web.
	/// `existingProviders` are the names already saved when adding; omit the rotating key when rotating.
	func problems(existingProviders: [String] = []) -> ByokKeyProblems {
		let name = trimmed(provider)
		let duplicate: String? = existingProviders.contains(name)
			? "A key named \(name) is already saved. Rotate it, or use another name (e.g. \(ByokCatalog.freeProviderName(name, existing: existingProviders))) to add another."
			: nil
		let providerProblem = ByokCatalog.providerNameProblem(name) ?? duplicate
		let apiKeyLine = lineProblem(apiKey, name: "key")

		switch kind {
		case .cloudflare:
			let token = trimmed(gatewayToken)
			let key = trimmed(apiKey)
			return ByokKeyProblems(
				provider: providerProblem,
				apiKey: apiKeyLine,
				accountId: ByokCatalog.cloudflareAccountIdProblem(trimmed(accountId)),
				cloudflareGatewayId: ByokCatalog.cloudflareGatewayIdProblem(
					trimmed(cloudflareGatewayId)),
				gatewayToken: token.isEmpty && key.isEmpty
					? "Enter a gateway token, a provider key, or both."
					: lineProblem(gatewayToken, name: "token")
			)
		case .provider:
			let key = trimmed(apiKey)
			return ByokKeyProblems(
				provider: providerProblem,
				apiKey: key.isEmpty ? "Enter the provider key." : apiKeyLine,
				gatewayId: trimmed(gatewayId).count > ByokCatalog.providerNameMax
					? "Gateway ID must be 64 characters or fewer." : nil,
				baseUrl: endpointProblem()
			)
		}
	}

	func firstProblem(existingProviders: [String] = []) -> String? {
		problems(existingProviders: existingProviders).first
	}

	func isValid(existingProviders: [String] = []) -> Bool {
		problems(existingProviders: existingProviders).isEmpty
	}

	/// What a filled-in form saves or tests.
	func request() -> ByokKeySubmission {
		let name = trimmed(provider)
		let key = trimmed(apiKey)
		switch kind {
		case .cloudflare:
			return ByokKeySubmission(
				provider: name,
				input: OrgProviderKeyInput(
					apiKey: key,
					gatewayToken: trimmed(gatewayToken),
					gatewayId: nil,
					baseUrl: ByokCatalog.cloudflareGatewayBaseUrl(
						accountId: trimmed(accountId),
						gatewayId: trimmed(cloudflareGatewayId))
				)
			)
		case .provider:
			return ByokKeySubmission(
				provider: name,
				input: OrgProviderKeyInput(
					apiKey: key,
					gatewayToken: nil,
					gatewayId: trimmed(gatewayId),
					baseUrl: trimmed(baseUrl)
				)
			)
		}
	}

	private func trimmed(_ value: String) -> String {
		value.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private func lineProblem(_ value: String, name: String) -> String? {
		let text = trimmed(value)
		return text.unicodeScalars.contains { $0 == "\r" || $0 == "\n" }
			? "The \(name) must be a single line." : nil
	}

	private func endpointProblem() -> String? {
		let name = trimmed(provider)
		let urlText = trimmed(baseUrl)
		if urlText.isEmpty {
			// Only a known vendor has an API of its own to fall back to.
			if ByokCatalog.providerNameProblem(name) == nil, !ByokCatalog.isVendor(name),
				trimmed(gatewayId).isEmpty
			{
				return "A provider of your own needs a base URL: the endpoint of your gateway."
			}
			return nil
		}
		if urlText.contains("<") || urlText.contains(">") {
			return "Replace the <placeholders> in the URL with your own values."
		}
		guard let url = URL(string: urlText), let scheme = url.scheme?.lowercased(),
			scheme == "http" || scheme == "https", let host = url.host, !host.isEmpty
		else {
			return "Enter a valid URL (e.g. https://api.minimax.io/v1)."
		}
		return nil
	}
}

// Free-function spellings matching the shared TypeScript definition, for callers porting web logic.
public func byokProviderNameProblem(_ name: String) -> String? {
	ByokCatalog.providerNameProblem(name)
}

public func isByokVendor(_ provider: String) -> Bool {
	ByokCatalog.isVendor(provider)
}

public func freeProviderName(_ base: String, existing: [String]) -> String {
	ByokCatalog.freeProviderName(base, existing: existing)
}

public func cloudflareAccountIdProblem(_ accountId: String) -> String? {
	ByokCatalog.cloudflareAccountIdProblem(accountId)
}

public func cloudflareGatewayIdProblem(_ gatewayId: String) -> String? {
	ByokCatalog.cloudflareGatewayIdProblem(gatewayId)
}

public func cloudflareGatewayBaseUrl(accountId: String, gatewayId: String) -> String {
	ByokCatalog.cloudflareGatewayBaseUrl(accountId: accountId, gatewayId: gatewayId)
}

public func parseCloudflareGatewayUrl(_ baseUrl: String?) -> CloudflareGatewayInfo? {
	ByokCatalog.parseCloudflareGatewayUrl(baseUrl)
}

// MARK: - Live Provider Models & Picker Options

/// One option in a model Picker, in the shape json-render uses (`{value,label,detail}`).
public struct ProviderModelOption: Identifiable, Hashable, Sendable {
	public let id: String
	public let label: String
	public let detail: String?

	public var value: String { id }

	public init(id: String, label: String, detail: String? = nil) {
		self.id = id
		self.label = label
		self.detail = detail
	}

	public init(value: String, label: String, detail: String? = nil) {
		self.init(id: value, label: label, detail: detail)
	}

	/// The json-render Picker option object (`{value,label,detail}`).
	public var specJSON: JSONValue {
		.object([
			"value": .string(id),
			"label": .string(label),
			"detail": detail.map { JSONValue.string($0) } ?? .null,
		])
	}
}

public enum ProviderModelMerge {
	/// Reads json-render Picker options (`{value,label,detail}`), skipping malformed or duplicate ids.
	public static func options(fromSpec specOptions: [JSONValue]) -> [ProviderModelOption] {
		var seen = Set<String>()
		var result: [ProviderModelOption] = []
		for raw in specOptions {
			guard let value = raw["value"]?.string, !value.isEmpty,
				seen.insert(value).inserted
			else { continue }
			let label = raw["label"]?.string ?? value
			let detail = raw["detail"]?.string
			result.append(ProviderModelOption(id: value, label: label, detail: detail))
		}
		return result
	}

	/// Writes options as json-render Picker option objects (`{value,label,detail}`).
	public static func specJSON(_ options: [ProviderModelOption]) -> [JSONValue] {
		options.map(\.specJSON)
	}

	/// Static options first, then live models the static options do not already list. Live models
	/// whose id or label contains `search` (case-insensitive) are kept, capped at `limit` (0 = all).
	/// Each live model's detail is its model id, as in the web picker.
	public static func merge(
		static staticOptions: [ProviderModelOption],
		live: [OrgProviderModelsResponse.ProviderModel],
		search: String = "",
		limit: Int = 50
	) -> [ProviderModelOption] {
		var result = staticOptions
		var seen = Set(staticOptions.map(\.id))
		let query = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
		var added = 0
		for model in live {
			let id = model.id.trimmingCharacters(in: .whitespacesAndNewlines)
			guard !id.isEmpty, !seen.contains(id) else { continue }
			let label = model.label.trimmingCharacters(in: .whitespacesAndNewlines)
			if !query.isEmpty, !id.lowercased().contains(query),
				!label.lowercased().contains(query)
			{
				continue
			}
			if limit > 0, added >= limit { break }
			result.append(ProviderModelOption(id: id, label: label.isEmpty ? id : label, detail: id))
			seen.insert(id)
			added += 1
		}
		return result
	}

	/// Static option ids (the catalog/spec `value`s) first, then unlisted live provider models.
	public static func merge(
		live: [OrgProviderModelsResponse.ProviderModel],
		staticOptions: [String],
		search: String = "",
		limit: Int = 50
	) -> [ProviderModelOption] {
		let staticChoices = staticOptions.map { ProviderModelOption(id: $0, label: $0) }
		return merge(static: staticChoices, live: live, search: search, limit: limit)
	}

	/// Merges live models into json-render Picker option objects; returns objects ready for a Picker.
	public static func merge(
		live: [OrgProviderModelsResponse.ProviderModel],
		staticSpec: [JSONValue],
		search: String = "",
		limit: Int = 50
	) -> [JSONValue] {
		let staticChoices = options(fromSpec: staticSpec)
		return specJSON(merge(static: staticChoices, live: live, search: search, limit: limit))
	}

	public static func mergeSpec(
		staticSpec: [JSONValue],
		live: [OrgProviderModelsResponse.ProviderModel],
		search: String = "",
		limit: Int = 50
	) -> [JSONValue] {
		merge(live: live, staticSpec: staticSpec, search: search, limit: limit)
	}
}

/// Builds the model picker options from static spec option ids plus live provider models.
public func orgModelPickerOptions(
	live: [OrgProviderModelsResponse.ProviderModel],
	staticOptions: [String] = [],
	search: String = "",
	limit: Int = 50
) -> [ProviderModelOption] {
	ProviderModelMerge.merge(live: live, staticOptions: staticOptions, search: search, limit: limit)
}

// MARK: - AppModel People Helpers

public extension AppModel {
	/// Changes a member's org role (`PATCH /api/v1/orgs/:orgId/members/:memberId`), then reloads members.
	func changeMemberRole(memberID: String, role: OrgRole) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await client.changeMemberRole(orgId: orgID, memberId: memberID, role: role)
		await loadMembers()
	}

	/// Removes a member from the selected org (`DELETE /api/v1/orgs/:orgId/members/:memberId`).
	func removeMember(memberID: String) async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await client.removeMember(orgId: orgID, memberId: memberID)
		await loadMembers()
	}

	/// Leaves the selected org, then reloads the remaining orgs.
	func leaveOrganization() async throws {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		_ = try await client.leaveOrganization(orgId: orgID)
		await loadOrgs()
	}

	/// Asks the server for the models the selected org's stored key for `provider` lists live.
	func providerModels(provider: String) async throws -> OrgProviderModelsResponse {
		guard let orgID = selectedOrgID else { throw SignInError.notSignedIn }
		return try await client.providerModels(orgId: orgID, provider: provider)
	}
}
