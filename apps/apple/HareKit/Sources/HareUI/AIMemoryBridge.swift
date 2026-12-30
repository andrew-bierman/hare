#if !os(watchOS) && !os(tvOS)
import AIElementsSwift
#endif
import SwiftUI

/// Platform-independent category for a parsed markdown memory entry.
public enum HareMemoryCategory: String, CaseIterable, Equatable, Hashable, Sendable {
	case preference
	case fact
	case instruction
	case context
	case episode
}

/// One parsed line entry extracted from an agent's markdown memory document.
public struct HareMemoryEntry: Identifiable, Equatable, Hashable, Sendable {
	public let id: String
	public let lineIndex: Int
	public let title: String
	public let content: String
	public let category: HareMemoryCategory
	public let section: String?

	public init(
		id: String? = nil,
		lineIndex: Int,
		title: String,
		content: String,
		category: HareMemoryCategory = .fact,
		section: String? = nil
	) {
		self.id = id ?? "line-\(lineIndex)"
		self.lineIndex = lineIndex
		self.title = title
		self.content = content
		self.category = category
		self.section = section
	}
}

/// Pure parser and surgical line-removal utility for markdown agent memory documents.
public enum HareMemoryParser {
	/// Parses markdown headings and bullet/plain lines into categorized memory cards.
	public static func parse(_ markdown: String) -> [HareMemoryEntry] {
		let lines = markdown.split(separator: "\n", omittingEmptySubsequences: false)
		var entries: [HareMemoryEntry] = []
		var currentSection: String?
		var currentCategory: HareMemoryCategory = .fact

		for (index, rawLine) in lines.enumerated() {
			let trimmed = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
			guard !trimmed.isEmpty else { continue }

			if let heading = parseHeading(trimmed) {
				currentSection = heading
				currentCategory = classifyHeading(heading)
				continue
			}

			if isHorizontalRule(trimmed) {
				continue
			}

			let stripped = stripListMarker(trimmed)
			guard !stripped.isEmpty else { continue }

			let (title, content) = splitTitleAndContent(stripped, fallbackSection: currentSection)
			entries.append(
				HareMemoryEntry(
					lineIndex: index,
					title: title,
					content: content,
					category: currentCategory,
					section: currentSection
				)
			)
		}

		return entries
	}

	/// Removes a single entry by 0-based line index from `markdown`, collapsing redundant blank lines.
	public static func removing(lineIndex: Int, from markdown: String) -> String {
		var lines = markdown.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
		guard lineIndex >= 0, lineIndex < lines.count else { return markdown }
		lines.remove(at: lineIndex)

		// Collapse adjacent blank lines created by removal while preserving paragraph spacing elsewhere.
		var compacted: [String] = []
		compacted.reserveCapacity(lines.count)
		for line in lines {
			let isBlank = line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
			if isBlank, let last = compacted.last, last.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
				continue
			}
			compacted.append(line)
		}
		while let first = compacted.first, first.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
			compacted.removeFirst()
		}
		while let last = compacted.last, last.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
			compacted.removeLast()
		}
		return compacted.joined(separator: "\n")
	}

	private static func parseHeading(_ line: String) -> String? {
		var hashes = 0
		var idx = line.startIndex
		while idx < line.endIndex, line[idx] == "#", hashes < 6 {
			hashes += 1
			idx = line.index(after: idx)
		}
		guard hashes > 0, idx < line.endIndex, line[idx] == " " else { return nil }
		let title = line[idx...].trimmingCharacters(in: .whitespacesAndNewlines)
		return title.isEmpty ? nil : title
	}

	private static func classifyHeading(_ heading: String) -> HareMemoryCategory {
		let lower = heading.lowercased()
		if lower.contains("pref") || lower.contains("style") || lower.contains("tone") || lower.contains("format") {
			return .preference
		}
		if lower.contains("rule") || lower.contains("instruct") || lower.contains("guideline")
			|| lower.contains("constraint") || lower.contains("always") || lower.contains("never")
		{
			return .instruction
		}
		if lower.contains("context") || lower.contains("project") || lower.contains("work")
			|| lower.contains("role") || lower.contains("team") || lower.contains("stack")
		{
			return .context
		}
		if lower.contains("recent") || lower.contains("episode") || lower.contains("history")
			|| lower.contains("event") || lower.contains("session") || lower.contains("log")
		{
			return .episode
		}
		return .fact
	}

	private static func isHorizontalRule(_ line: String) -> Bool {
		let stripped = line.replacingOccurrences(of: " ", with: "")
		guard stripped.count >= 3 else { return false }
		return stripped.allSatisfy { $0 == "-" }
			|| stripped.allSatisfy { $0 == "*" }
			|| stripped.allSatisfy { $0 == "_" }
	}

	private static func stripListMarker(_ line: String) -> String {
		if line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("+ ") || line.hasPrefix("• ") {
			return String(line.dropFirst(2)).trimmingCharacters(in: .whitespaces)
		}
		// Match ordered list markers like "1. " or "12) ".
		var idx = line.startIndex
		while idx < line.endIndex, line[idx].isASCII, line[idx].isNumber {
			idx = line.index(after: idx)
		}
		if idx > line.startIndex, idx < line.endIndex, (line[idx] == "." || line[idx] == ")") {
			let after = line.index(after: idx)
			if after < line.endIndex, line[after] == " " {
				return String(line[line.index(after: after)...]).trimmingCharacters(in: .whitespaces)
			}
		}
		return line
	}

	private static func splitTitleAndContent(_ text: String, fallbackSection: String?) -> (String, String) {
		if text.hasPrefix("**"), let endBold = text.range(of: "**", range: text.index(text.startIndex, offsetBy: 2)..<text.endIndex) {
			let candidate = text[text.index(text.startIndex, offsetBy: 2)..<endBold.lowerBound]
				.trimmingCharacters(in: .whitespacesAndNewlines)
			var rest = text[endBold.upperBound...].trimmingCharacters(in: .whitespaces)
			if rest.hasPrefix(":") || rest.hasPrefix("—") || rest.hasPrefix("-") {
				rest = String(rest.dropFirst()).trimmingCharacters(in: .whitespaces)
			}
			if !candidate.isEmpty, candidate.count <= 48, !rest.isEmpty {
				return (candidate, rest)
			}
		}
		if let colon = text.firstIndex(of: ":") {
			let candidate = text[..<colon].trimmingCharacters(in: .whitespaces)
			let rest = text[text.index(after: colon)...].trimmingCharacters(in: .whitespaces)
			if !candidate.isEmpty, candidate.count <= 36, !candidate.contains("http"), !rest.isEmpty {
				return (candidate, rest)
			}
		}
		return (fallbackSection ?? "Memory", text)
	}
}

#if !os(watchOS) && !os(tvOS)
/// Maps `HareMemoryCategory` onto `AIElementsSwift.AIMemoryCategory`.
public func hareAIMemoryCategory(for category: HareMemoryCategory) -> AIMemoryCategory {
	switch category {
	case .preference: .preference
	case .fact: .fact
	case .instruction: .instruction
	case .context: .context
	case .episode: .episode
	}
}

/// Maps a parsed `HareMemoryEntry` onto `AIElementsSwift.AIMemoryItem`.
public func hareAIMemoryItem(from entry: HareMemoryEntry) -> AIMemoryItem {
	AIMemoryItem(
		id: entry.id,
		title: entry.title,
		content: entry.content,
		category: hareAIMemoryCategory(for: entry.category),
		source: entry.section
	)
}

/// Bridges parsed markdown memory entries onto `AIElementsSwift.AIMemoryList` with search,
/// category filter pills, copy, edit, and 1-tap forget support.
public struct HareAIMemoryList: View, Equatable {
	private let title: String
	private let entries: [HareMemoryEntry]
	private let onEdit: ((HareMemoryEntry) -> Void)?
	private let onForget: ((HareMemoryEntry) -> Void)?

	public init(
		title: String = "Saved Memories",
		entries: [HareMemoryEntry],
		onEdit: ((HareMemoryEntry) -> Void)? = nil,
		onForget: ((HareMemoryEntry) -> Void)? = nil
	) {
		self.title = title
		self.entries = entries
		self.onEdit = onEdit
		self.onForget = onForget
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.title == rhs.title && lhs.entries == rhs.entries
	}

	public var body: some View {
		let items = entries.map(hareAIMemoryItem(from:))
		let byID = Dictionary(entries.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
		AIMemoryList(
			title: title,
			items: items,
			onEdit: onEdit.map { handler in
				{ item in
					if let entry = byID[item.id] {
						handler(entry)
					}
				}
			},
			onForget: onForget.map { handler in
				{ item in
					if let entry = byID[item.id] {
						handler(entry)
					}
				}
			}
		)
		.hareAIElementsTheme()
	}
}
#endif
