import AIElementsSwift
import Foundation
import HareKit
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Extracts valid, deduplicated `AICitationSource` items from a message's `UIPart` array.
public func hareCitationSources(from parts: [UIPart]) -> [AICitationSource] {
	var rawSources: [AICitationSource] = []
	for part in parts {
		guard case .source(let rawURL, let rawTitle) = part,
			let trimmedURL = rawURL?.trimmingCharacters(in: .whitespacesAndNewlines),
			let url = URL(string: trimmedURL),
			AICitationSource.isValid(url)
		else {
			continue
		}
		let trimmedTitle = rawTitle?.trimmingCharacters(in: .whitespacesAndNewlines)
		let title = (trimmedTitle?.isEmpty == false ? trimmedTitle : nil) ?? AICitationSource.domain(for: url)
		rawSources.append(AICitationSource(title: title, url: url, snippet: ""))
	}
	return AISourcesGrouper.deduplicated(rawSources)
}

/// Bridges multiple `UIPart.source` citations onto `AIElementsSwift.AISources` with Liquid Glass styling,
/// domain grouping (`All` / `By domain`), and `Equatable` diffing.
public struct HareAISourcesDisclosure: View, Equatable {
	private let sources: [AICitationSource]
	private let initiallyExpanded: Bool
	private let maxDomainBadges: Int

	public init(
		parts: [UIPart],
		initiallyExpanded: Bool = false,
		maxDomainBadges: Int = 3
	) {
		self.sources = hareCitationSources(from: parts)
		self.initiallyExpanded = initiallyExpanded
		self.maxDomainBadges = maxDomainBadges
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.sources == rhs.sources
			&& lhs.initiallyExpanded == rhs.initiallyExpanded
			&& lhs.maxDomainBadges == rhs.maxDomainBadges
	}

	public var body: some View {
		AISources(
			sources: sources,
			initiallyExpanded: initiallyExpanded,
			maxDomainBadges: maxDomainBadges
		)
		.hareAIElementsTheme()
	}
}
#endif
