import Foundation
import Testing

@testable import HareKit

private actor ModelsFakeTransport: HTTPTransport {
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

private func makeModelsClient(
	handler: @escaping ModelsFakeTransport.Handler
) throws -> (APIClient, ModelsFakeTransport) {
	let store = InMemoryTokenStore()
	try store.save(TokenSet(accessToken: "tok_models", refreshToken: nil, expiresAt: .distantFuture))
	let transport = ModelsFakeTransport(handler)
	let client = APIClient(
		baseURL: URL(string: "https://hare.test")!, store: store, transport: transport)
	return (client, transport)
}

struct ProviderModelsTests {
	@Test func providerModelsDecodesLiveModelsFromTheCanonicalPath() async throws {
		let (client, transport) = try makeModelsClient { _ in
			(200, #"{"models":[{"id":"openai/gpt-4o","label":"GPT-4o"},{"id":"openai/gpt-4.1","label":"GPT-4.1"}],"detail":null}"#)
		}
		let response = try await client.providerModels(orgId: "org_1", provider: "openai")
		#expect(response.models.map(\.id) == ["openai/gpt-4o", "openai/gpt-4.1"])
		#expect(response.models.map(\.label) == ["GPT-4o", "GPT-4.1"])
		#expect(response.detail == nil)
		let request = try #require(await transport.requests.first)
		#expect(request.httpMethod == "GET")
		#expect(request.url?.path == "/api/v1/orgs/org_1/provider-keys/openai/models")
		#expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer tok_models")
	}

	@Test func providerModelsDecodesDetailWhenTheKeyIsUnusable() async throws {
		let (client, _) = try makeModelsClient { _ in
			(200, #"{"models":[],"detail":"The openai key is revoked."}"#)
		}
		let response = try await client.providerModels(orgId: "org_1", provider: "openai")
		#expect(response.models.isEmpty)
		#expect(response.detail == "The openai key is revoked.")
	}

	@Test func providerModelsDecodesMissingDetailAsNil() throws {
		let response = try JSONDecoder().decode(
			OrgProviderModelsResponse.self,
			from: Data(#"{"models":[{"id":"openai/gpt-4o","label":"GPT-4o"}]}"#.utf8))
		#expect(response.detail == nil)
		#expect(response.models == [OrgProviderModelsResponse.ProviderModel(id: "openai/gpt-4o", label: "GPT-4o")])
	}

	@Test func mergeAppendsUnlistedLiveModelsAfterStaticSpecObjects() {
		let staticSpec: [JSONValue] = [
			["value": "@cf/moonshotai/kimi-k2.6", "label": "kimi-k2.6", "detail": "$0.60 / $2.50 per M"],
			["value": "openai/gpt-4o", "label": "GPT-4o", "detail": "Runs on your OPENAI AI Gateway key"],
		]
		let live: [OrgProviderModelsResponse.ProviderModel] = [
			.init(id: "openai/gpt-4o", label: "GPT-4o live"),
			.init(id: "openai/gpt-4.1", label: "GPT-4.1"),
			.init(id: "openai/gpt-4.1", label: "GPT-4.1 duplicate"),
			.init(id: "  ", label: "Blank"),
		]

		let staticChoices = ProviderModelMerge.options(fromSpec: staticSpec)
		let options = ProviderModelMerge.merge(static: staticChoices, live: live)
		#expect(options == [
			ProviderModelOption(
				id: "@cf/moonshotai/kimi-k2.6", label: "kimi-k2.6", detail: "$0.60 / $2.50 per M"),
			ProviderModelOption(
				id: "openai/gpt-4o", label: "GPT-4o", detail: "Runs on your OPENAI AI Gateway key"),
			ProviderModelOption(id: "openai/gpt-4.1", label: "GPT-4.1", detail: "openai/gpt-4.1"),
		])
		let spec = ProviderModelMerge.merge(live: live, staticSpec: staticSpec)
		#expect(spec == ProviderModelMerge.specJSON(options))
		#expect(ProviderModelMerge.mergeSpec(staticSpec: staticSpec, live: live) == spec)
	}

	@Test func mergeBuildsOptionsFromStaticStrings() {
		let live: [OrgProviderModelsResponse.ProviderModel] = [
			.init(id: "openai/gpt-4o", label: "GPT-4o"),
			.init(id: "openai/gpt-4.1", label: "GPT-4.1"),
		]
		let options = ProviderModelMerge.merge(
			live: live, staticOptions: ["@cf/moonshotai/kimi-k2.6", "openai/gpt-4o"])
		#expect(options.map(\.id) == [
			"@cf/moonshotai/kimi-k2.6", "openai/gpt-4o", "openai/gpt-4.1",
		])
		#expect(options[0] == ProviderModelOption(id: "@cf/moonshotai/kimi-k2.6", label: "@cf/moonshotai/kimi-k2.6"))
		#expect(options[1].detail == nil)
		#expect(options[2] == ProviderModelOption(id: "openai/gpt-4.1", label: "GPT-4.1", detail: "openai/gpt-4.1"))
		#expect(orgModelPickerOptions(live: live, staticOptions: ["openai/gpt-4o"]) == [
			ProviderModelOption(id: "openai/gpt-4o", label: "openai/gpt-4o"),
			ProviderModelOption(id: "openai/gpt-4.1", label: "GPT-4.1", detail: "openai/gpt-4.1"),
		])
	}

	@Test func mergeCapsLiveModelsAndFiltersBySearch() {
		let live = (0..<5).map {
			OrgProviderModelsResponse.ProviderModel(id: "openai/model-\($0)", label: "Model \($0)")
		}
		let limited = ProviderModelMerge.merge(
			static: [ProviderModelOption(id: "static", label: "Static")], live: live, limit: 2)
		#expect(limited.map(\.id) == ["static", "openai/model-0", "openai/model-1"])

		let searched = ProviderModelMerge.merge(
			static: [ProviderModelOption(id: "static", label: "Static")], live: live, search: "MODEL-3")
		#expect(searched.map(\.id) == ["static", "openai/model-3"])

		let whitespaceSearch = ProviderModelMerge.merge(
			static: [ProviderModelOption(id: "static", label: "Static")], live: live, search: "   ")
		#expect(whitespaceSearch.count == 6)

		let unlimited = ProviderModelMerge.merge(
			static: [], live: live, search: "model", limit: 0)
		#expect(unlimited.count == 5)

		let unicodeLive = [
			OrgProviderModelsResponse.ProviderModel(id: "custom/cafe", label: "Café Reasoning"),
		]
		let unicodeMatch = ProviderModelMerge.merge(
			static: [], live: unicodeLive, search: "café")
		#expect(unicodeMatch.map(\.id) == ["custom/cafe"])
	}

	@Test func specJSONEmitsValueLabelDetailObjects() {
		let option = ProviderModelOption(id: "openai/gpt-4o", label: "GPT-4o", detail: "openai/gpt-4o")
		#expect(option.value == "openai/gpt-4o")
		#expect(option.specJSON == [
			"value": "openai/gpt-4o",
			"label": "GPT-4o",
			"detail": "openai/gpt-4o",
		])
		#expect(ProviderModelMerge.specJSON([ProviderModelOption(id: "x", label: "X")]) == [
			["value": "x", "label": "X", "detail": .null]
		])
	}

	@Test func optionsFromSpecSkipsMalformedAndDuplicateEntries() {
		let spec: [JSONValue] = [
			["value": "openai/gpt-4o", "label": "GPT-4o", "detail": "first"],
			["label": "No value"],
			"not an object",
			["value": "openai/gpt-4o", "label": "Duplicate"],
			["value": "openai/gpt-4.1"],
		]
		#expect(ProviderModelMerge.options(fromSpec: spec) == [
			ProviderModelOption(id: "openai/gpt-4o", label: "GPT-4o", detail: "first"),
			ProviderModelOption(id: "openai/gpt-4.1", label: "openai/gpt-4.1"),
		])
	}

	@Test @MainActor func appModelProviderModelsUsesSelectedOrg() async throws {
		let model = AppModel(client: StubHareClient())
		await model.signIn(using: { _, _ in throw CancellationError() })
		let response = try await model.providerModels(provider: "anthropic")
		#expect(response.models.first?.id == "anthropic/default")
	}
}
