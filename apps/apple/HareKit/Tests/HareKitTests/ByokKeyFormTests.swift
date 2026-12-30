import Foundation
import Testing

@testable import HareKit

private let cloudflareAccount = String(repeating: "a", count: 32)

struct ByokKeyFormTests {
	// MARK: - Cloudflare AI Gateway

	@Test func cloudflareFormBuildsUnifiedGatewayInput() {
		var form = ByokKeyForm.cloudflare(existingProviders: [])
		#expect(form.kind == .cloudflare)
		#expect(form.provider == "cfgateway")
		#expect(form.cloudflareGatewayId == "default")
		#expect(form.problems().accountId == "Enter your Cloudflare account ID.")
		#expect(form.problems().gatewayToken == "Enter a gateway token, a provider key, or both.")

		form.accountId = cloudflareAccount
		form.gatewayToken = "  cf-token-123  "
		#expect(form.problems() == .none)

		let request = form.request()
		#expect(request.provider == "cfgateway")
		#expect(request.input.apiKey == nil)
		#expect(request.input.gatewayToken == "cf-token-123")
		#expect(request.input.gatewayId == nil)
		#expect(request.input.baseUrl
			== "https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/default/compat")
	}

	@Test func cloudflareGatewayCanBeSuffixedBesideAnExistingOne() {
		var form = ByokKeyForm.cloudflare(existingProviders: ["cfgateway"])
		#expect(form.provider == "cfgateway-2")
		form.accountId = cloudflareAccount
		form.gatewayToken = "tok"
		#expect(form.isValid())

		let third = ByokKeyForm.cloudflare(existingProviders: ["cfgateway", "cfgateway-2"])
		#expect(third.provider == "cfgateway-3")
	}

	@Test func cloudflareFormAcceptsAProviderKeyInsteadOfAGatewayToken() {
		var form = ByokKeyForm.cloudflare()
		form.accountId = String(repeating: "F", count: 32)
		form.gatewayToken = ""
		form.apiKey = "sk-provider"
		#expect(form.problems() == .none)
		let request = form.request()
		#expect(request.input.apiKey == "sk-provider")
		#expect(request.input.gatewayToken == nil)
		#expect(request.input.baseUrl?.contains("/v1/\(String(repeating: "F", count: 32))/default/compat") == true)
	}

	@Test func cloudflareFormAcceptsBothCredentials() {
		var form = ByokKeyForm.cloudflare()
		form.accountId = cloudflareAccount
		form.gatewayToken = "cf-token"
		form.apiKey = "sk-provider"
		#expect(form.problems() == .none)
		let request = form.request()
		#expect(request.input.apiKey == "sk-provider")
		#expect(request.input.gatewayToken == "cf-token")
	}

	@Test func cloudflareValidationMatchesTheSharedDefinition() {
		var form = ByokKeyForm.cloudflare()
		form.provider = "cfgateway"
		form.accountId = "not-an-account"
		form.cloudflareGatewayId = "bad id!"
		form.gatewayToken = "tok"
		let problems = form.problems()
		#expect(problems.accountId == "An account ID is 32 letters and digits (0-9, a-f).")
		#expect(problems.cloudflareGatewayId == "A gateway ID is up to 64 letters, digits, dashes or underscores.")
		#expect(problems.provider == nil)

		form.cloudflareGatewayId = ""
		#expect(form.problems().cloudflareGatewayId == "Enter your gateway ID.")
	}

	@Test func multilineSecretsAreRejected() {
		var cloudflare = ByokKeyForm.cloudflare()
		cloudflare.accountId = cloudflareAccount
		cloudflare.gatewayToken = "tok\nline"
		#expect(cloudflare.problems().gatewayToken == "The token must be a single line.")

		cloudflare.gatewayToken = "tok"
		cloudflare.apiKey = "sk\r\nline"
		#expect(cloudflare.problems().apiKey == "The key must be a single line.")

		let provider = ByokKeyForm(kind: .provider, provider: "openai", apiKey: "sk\nline")
		#expect(provider.problems().apiKey == "The key must be a single line.")
	}

	// MARK: - Provider / Custom Gateway

	@Test func providerFormRequiresAKeyAndDirectsVendorsToTheirOwnAPI() {
		var form = ByokKeyForm(kind: .provider, provider: "openai", apiKey: "")
		#expect(form.problems().apiKey == "Enter the provider key.")
		#expect(form.problems().baseUrl == nil)

		form.apiKey = "  sk-openai-123  "
		#expect(form.problems() == .none)
		let request = form.request()
		#expect(request.provider == "openai")
		#expect(request.input.apiKey == "sk-openai-123")
		#expect(request.input.gatewayToken == nil)
		#expect(request.input.gatewayId == nil)
		#expect(request.input.baseUrl == nil)
	}

	@Test func customGatewayFormNeedsABaseUrlOrAGatewayId() {
		var form = ByokKeyForm(kind: .provider, provider: "openrouter", apiKey: "sk-or-123")
		#expect(form.problems().baseUrl
			== "A provider of your own needs a base URL: the endpoint of your gateway.")

		form.baseUrl = "https://openrouter.ai/api/v1"
		#expect(form.problems() == .none)
		let request = form.request()
		#expect(request.input.baseUrl == "https://openrouter.ai/api/v1")
		#expect(request.input.gatewayId == nil)

		form.baseUrl = ""
		form.gatewayId = "gw-123"
		#expect(form.problems() == .none)
		#expect(form.request().input.gatewayId == "gw-123")
	}

	@Test func liteLLMPresetPlaceholderFailsUntilReplaced() throws {
		let preset = try #require(ByokCatalog.gatewayPresets.first { $0.label == "LiteLLM" })
		var form = ByokKeyForm(kind: .provider, provider: preset.provider, apiKey: "sk-litellm")
		form.baseUrl = preset.baseUrl
		#expect(form.problems().baseUrl == "Replace the <placeholders> in the URL with your own values.")

		form.baseUrl = "https://litellm.example.com/v1"
		#expect(form.problems() == .none)
	}

	@Test func openRouterPresetIsValid() throws {
		let preset = try #require(ByokCatalog.gatewayPresets.first { $0.label == "OpenRouter" })
		#expect(preset.provider == "openrouter")
		#expect(preset.baseUrl == "https://openrouter.ai/api/v1")
		#expect(ByokCatalog.gatewayPresets.map(\.label) == ["OpenRouter", "LiteLLM"])
		#expect(ByokCatalog.vendors == ["google", "minimax", "anthropic", "openai"])

		let form = ByokKeyForm(kind: .provider, provider: preset.provider, apiKey: "sk", baseUrl: preset.baseUrl)
		#expect(form.problems() == .none)
	}

	@Test func baseUrlMustBeAValidHTTPURL() {
		var form = ByokKeyForm(kind: .provider, provider: "mygw", apiKey: "sk", baseUrl: "not a url")
		#expect(form.problems().baseUrl == "Enter a valid URL (e.g. https://api.minimax.io/v1).")
		form.baseUrl = "ftp://gateway.example.com/v1"
		#expect(form.problems().baseUrl == "Enter a valid URL (e.g. https://api.minimax.io/v1).")
		form.baseUrl = "http://gateway.example.com/v1"
		#expect(form.problems() == .none)
	}

	@Test func providerNameRulesMatchTheSharedDefinition() {
		var form = ByokKeyForm(kind: .provider, provider: "", apiKey: "sk")
		#expect(form.problems().provider == "Enter a provider name.")

		form.provider = "OpenAI"
		#expect(form.problems().provider
			== "Use lowercase letters, digits, dots, dashes or underscores: model IDs start with this name.")

		form.provider = "dynamic"
		#expect(form.problems().provider == "\"dynamic\" is reserved. Choose another name.")

		form.provider = "custom-foo"
		#expect(form.problems().provider
			== "Save it as \"foo\": the custom- prefix belongs to the model ID.")

		form.provider = "openai"
		#expect(form.problems(existingProviders: ["openai"]).provider
			== "A key named openai is already saved. Rotate it, or use another name (e.g. openai-2) to add another.")

		form.provider = "  openai  "
		#expect(form.problems().provider == nil)
		#expect(form.request().provider == "openai")
	}

	@Test func gatewayIdIsLimitedTo64Characters() {
		let long = String(repeating: "g", count: 65)
		let form = ByokKeyForm(
			kind: .provider, provider: "openai", apiKey: "sk", gatewayId: long,
			baseUrl: "https://gateway.example.com/v1")
		#expect(form.problems().gatewayId == "Gateway ID must be 64 characters or fewer.")
	}

	// MARK: - Rotation and parsing

	@Test func rotatingAUnifiedCloudflareKeyOpensTheCloudflareFlow() {
		let key = OrgProviderKey(
			id: "key_cf", organizationId: "org_1", provider: "cfgateway", last4: "9876",
			gatewayId: "hare-prod",
			baseUrl: "https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/hare-prod/compat")
		let form = ByokKeyForm.rotate(key)
		#expect(form.kind == .cloudflare)
		#expect(form.provider == "cfgateway")
		#expect(form.accountId == cloudflareAccount)
		#expect(form.cloudflareGatewayId == "hare-prod")
		#expect(form.gatewayToken.isEmpty)
	}

	@Test func rotatingASingleProviderCloudflareKeyKeepsItsBaseUrl() {
		let key = OrgProviderKey(
			id: "key_cf", organizationId: "org_1", provider: "cfgateway", last4: "9876",
			baseUrl: "https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/hare-prod/openai")
		let form = ByokKeyForm.rotate(key)
		#expect(form.kind == .provider)
		#expect(form.provider == "cfgateway")
		#expect(form.baseUrl == (key.baseUrl ?? ""))
	}

	@Test func rotatingACustomGatewayPreservesGatewayIdAndBaseUrl() {
		let key = OrgProviderKey(
			id: "key_or", organizationId: "org_1", provider: "openrouter", last4: "1234",
			gatewayId: "gw_1", baseUrl: "https://openrouter.ai/api/v1")
		#expect(ByokKeyForm.rotate(key) == ByokKeyForm(
			kind: .provider, provider: "openrouter", gatewayId: "gw_1",
			baseUrl: "https://openrouter.ai/api/v1"))
		#expect(ByokKeyForm.rotate(key: key).baseUrl == "https://openrouter.ai/api/v1")
	}

	@Test func parsesCloudflareGatewayUrls() {
		let unified = ByokCatalog.parseCloudflareGatewayUrl(
			"https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/prod/compat/")
		#expect(unified == CloudflareGatewayInfo(
			accountId: cloudflareAccount, gatewayId: "prod", unified: true))

		let single = parseCloudflareGatewayUrl(
			"https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/prod/openai")
		#expect(single == CloudflareGatewayInfo(
			accountId: cloudflareAccount, gatewayId: "prod", unified: false))

		#expect(parseCloudflareGatewayUrl(nil) == nil)
		#expect(parseCloudflareGatewayUrl("") == nil)
		#expect(parseCloudflareGatewayUrl("http://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/prod/compat") == nil)
		#expect(parseCloudflareGatewayUrl("https://example.com/v1/\(cloudflareAccount)/prod/compat") == nil)
		#expect(parseCloudflareGatewayUrl("https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)") == nil)
	}

	@Test func freeProviderNameContinuesTheSequence() {
		#expect(freeProviderName("cfgateway", existing: []) == "cfgateway")
		#expect(freeProviderName("cfgateway", existing: ["cfgateway"]) == "cfgateway-2")
		#expect(freeProviderName("cfgateway", existing: ["cfgateway", "cfgateway-2"]) == "cfgateway-3")
	}

	@Test func sharedFreeFunctionSpellingsMatchTheCatalog() {
		#expect(isByokVendor("anthropic"))
		#expect(isByokVendor("openrouter") == false)
		#expect(cloudflareAccountIdProblem(cloudflareAccount) == nil)
		#expect(cloudflareGatewayIdProblem("hare-prod") == nil)
		#expect(cloudflareGatewayBaseUrl(accountId: cloudflareAccount, gatewayId: "gw")
			== "https://gateway.ai.cloudflare.com/v1/\(cloudflareAccount)/gw/compat")
		#expect(byokProviderNameProblem("openai") == nil)
	}

	@Test func asciiValidatorsEnforceLengthAndCharacterBoundariesAndRedactionStripsSecrets() {
		#expect(ByokCatalog.providerNameProblem(String(repeating: "a", count: 64)) == nil)
		#expect(ByokCatalog.providerNameProblem(String(repeating: "a", count: 65)) != nil)
		#expect(ByokCatalog.providerNameProblem("-starts-dash") != nil)
		#expect(ByokCatalog.providerNameProblem("my_gw.v1-beta") == nil)
		#expect(ByokCatalog.providerNameProblem("café") != nil)

		#expect(ByokCatalog.cloudflareAccountIdProblem("0123456789abcdefABCDEF0123456789") == nil)
		#expect(ByokCatalog.cloudflareAccountIdProblem(String(repeating: "a", count: 31)) != nil)
		#expect(ByokCatalog.cloudflareAccountIdProblem(String(repeating: "a", count: 33)) != nil)
		#expect(ByokCatalog.cloudflareAccountIdProblem(String(repeating: "g", count: 32)) != nil)

		#expect(ByokCatalog.cloudflareGatewayIdProblem(String(repeating: "A", count: 64)) == nil)
		#expect(ByokCatalog.cloudflareGatewayIdProblem(String(repeating: "A", count: 65)) != nil)
		#expect(ByokCatalog.cloudflareGatewayIdProblem("gw_prod-01") == nil)
		#expect(ByokCatalog.cloudflareGatewayIdProblem("gw.prod") != nil)

		let problems = ByokKeyProblems(apiKey: "key err", baseUrl: "url err")
		#expect(problems.first == "key err")
		#expect(!problems.isEmpty)

		let input = OrgProviderKeyInput(apiKey: "sk-secret", gatewayToken: "cf-tok")
		#expect(input.redact("failed sk-secret via cf-tok") == "failed [redacted] via [redacted]")
	}
}
