import AIElementsSwift
import Foundation
import HareKit
import Testing
@testable import HareUI

#if !os(watchOS) && !os(tvOS)
@Suite("HareUI AISources bridge")
struct AISourcesBridgeTests {
	@Test func extractsValidDeduplicatedSourcesAndFallsBackToDomain() {
		let parts: [UIPart] = [
			.text("Answer text", streaming: false),
			.source(url: "https://developer.apple.com/documentation/swiftui", title: "SwiftUI Docs"),
			.source(url: "https://developer.apple.com/documentation/swiftui", title: "Duplicate"),
			.source(url: "https://swift.org/blog/", title: "   "),
			.source(url: "javascript:alert(1)", title: "Unsafe"),
			.source(url: nil, title: "No URL"),
		]

		let sources = hareCitationSources(from: parts)
		#expect(sources.count == 2)
		#expect(sources[0].title == "SwiftUI Docs")
		#expect(sources[0].domain == "developer.apple.com")
		#expect(sources[1].title == "swift.org")
		#expect(sources[1].domain == "swift.org")
	}

	@MainActor
	@Test func sourcesDisclosureEquatableComparesNormalizedSources() {
		let a: [UIPart] = [
			.source(url: "https://example.com/1", title: "One"),
			.source(url: "https://example.com/2", title: "Two"),
		]
		let b: [UIPart] = [
			.source(url: "https://example.com/1", title: "One"),
			.source(url: "https://example.com/1", title: "One duplicate"),
			.source(url: "https://example.com/2", title: "Two"),
		]
		let c: [UIPart] = [
			.source(url: "https://example.com/3", title: "Three"),
		]
		#expect(HareAISourcesDisclosure(parts: a) == HareAISourcesDisclosure(parts: b))
		#expect(HareAISourcesDisclosure(parts: a) != HareAISourcesDisclosure(parts: c))
	}
}
#endif
