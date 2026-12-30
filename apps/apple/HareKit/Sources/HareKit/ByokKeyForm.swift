import Foundation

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
	private static let vendorSet: Set<String> = Set(vendors)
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
		vendorSet.contains(provider)
	}

	/// `base`, or `base-2`, `base-3`… when that name is taken, so a second gateway of the same kind
	/// can be added beside the first instead of replacing its key.
	public static func freeProviderName(_ base: String, existing: [String]) -> String {
		guard existing.contains(base) else { return base }
		let taken = Set(existing)
		var next = 2
		while taken.contains("\(base)-\(next)") { next += 1 }
		return "\(base)-\(next)"
	}

	/// Why a name cannot be saved as a BYOK provider, or nil. Mirrors `byokProviderNameProblem` in
	/// `packages/definition/src/sampling.ts`.
	public static func providerNameProblem(_ name: String) -> String? {
		if name.isEmpty { return "Enter a provider name." }
		if name.count > providerNameMax {
			return "Provider name must be \(providerNameMax) characters or fewer."
		}
		if !isValidProviderName(name) {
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
		return isValidCloudflareAccountId(accountId)
			? nil : "An account ID is 32 letters and digits (0-9, a-f)."
	}

	public static func cloudflareGatewayIdProblem(_ gatewayId: String) -> String? {
		if gatewayId.isEmpty { return "Enter your gateway ID." }
		return isValidCloudflareGatewayId(gatewayId)
			? nil : "A gateway ID is up to 64 letters, digits, dashes or underscores."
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
		let parts = components.path.split(separator: "/")
		guard parts.count >= 3, parts[0] == "v1", !parts[1].isEmpty, !parts[2].isEmpty else { return nil }
		return CloudflareGatewayInfo(
			accountId: String(parts[1]),
			gatewayId: String(parts[2]),
			unified: parts.count >= 4 && parts[3] == "compat"
		)
	}

	private static func isValidProviderName(_ name: String) -> Bool {
		let utf8 = name.utf8
		guard let first = utf8.first, isLowerAlnum(first) else { return false }
		for b in utf8.dropFirst() {
			guard isLowerAlnum(b) || b == 0x5F || b == 0x2E || b == 0x2D else { return false }
		}
		return true
	}

	private static func isValidCloudflareAccountId(_ accountId: String) -> Bool {
		let utf8 = accountId.utf8
		guard utf8.count == 32 else { return false }
		for b in utf8 {
			let isHex =
				(b >= 0x30 && b <= 0x39)
				|| (b >= 0x61 && b <= 0x66)
				|| (b >= 0x41 && b <= 0x46)
			guard isHex else { return false }
		}
		return true
	}

	private static func isValidCloudflareGatewayId(_ gatewayId: String) -> Bool {
		let utf8 = gatewayId.utf8
		guard !utf8.isEmpty, utf8.count <= 64 else { return false }
		for b in utf8 {
			let isAllowed =
				(b >= 0x41 && b <= 0x5A)
				|| (b >= 0x61 && b <= 0x7A)
				|| (b >= 0x30 && b <= 0x39)
				|| b == 0x5F || b == 0x2D
			guard isAllowed else { return false }
		}
		return true
	}

	private static func isLowerAlnum(_ b: UInt8) -> Bool {
		(b >= 0x61 && b <= 0x7A) || (b >= 0x30 && b <= 0x39)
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
		provider ?? apiKey ?? accountId ?? cloudflareGatewayId ?? gatewayToken ?? gatewayId ?? baseUrl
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
		let nameProblem = ByokCatalog.providerNameProblem(name)
		let duplicate: String? = existingProviders.contains(name)
			? "A key named \(name) is already saved. Rotate it, or use another name (e.g. \(ByokCatalog.freeProviderName(name, existing: existingProviders))) to add another."
			: nil
		let providerProblem = nameProblem ?? duplicate
		let key = trimmed(apiKey)
		let apiKeyLine = lineProblem(trimmedText: key, name: "key")

		switch kind {
		case .cloudflare:
			let token = trimmed(gatewayToken)
			return ByokKeyProblems(
				provider: providerProblem,
				apiKey: apiKeyLine,
				accountId: ByokCatalog.cloudflareAccountIdProblem(trimmed(accountId)),
				cloudflareGatewayId: ByokCatalog.cloudflareGatewayIdProblem(
					trimmed(cloudflareGatewayId)),
				gatewayToken: token.isEmpty && key.isEmpty
					? "Enter a gateway token, a provider key, or both."
					: lineProblem(trimmedText: token, name: "token")
			)
		case .provider:
			let trimmedGateway = trimmed(gatewayId)
			return ByokKeyProblems(
				provider: providerProblem,
				apiKey: key.isEmpty ? "Enter the provider key." : apiKeyLine,
				gatewayId: trimmedGateway.count > ByokCatalog.providerNameMax
					? "Gateway ID must be 64 characters or fewer." : nil,
				baseUrl: endpointProblem(
					name: name,
					providerNameValid: nameProblem == nil,
					trimmedGatewayId: trimmedGateway
				)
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

	private func lineProblem(trimmedText text: String, name: String) -> String? {
		text.utf8.contains(where: { $0 == 0x0D || $0 == 0x0A })
			? "The \(name) must be a single line." : nil
	}

	private func endpointProblem(
		name: String, providerNameValid: Bool, trimmedGatewayId: String
	) -> String? {
		let urlText = trimmed(baseUrl)
		if urlText.isEmpty {
			// Only a known vendor has an API of its own to fall back to.
			if providerNameValid, !ByokCatalog.isVendor(name), trimmedGatewayId.isEmpty {
				return "A provider of your own needs a base URL: the endpoint of your gateway."
			}
			return nil
		}
		if urlText.utf8.contains(where: { $0 == 0x3C || $0 == 0x3E }) {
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
