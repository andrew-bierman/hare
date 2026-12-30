import Foundation

/// Column horizontal alignment parsed from a GFM Markdown table separator row.
public enum HareMarkdownTableAlignment: Equatable, Hashable, Sendable {
	case leading
	case center
	case trailing
}

/// A parsed GitHub-Flavored Markdown table (header cells, per-column alignments, and normalized body rows).
public struct HareMarkdownTable: Equatable, Hashable, Sendable {
	public let headers: [String]
	public let alignments: [HareMarkdownTableAlignment]
	public let rows: [[String]]

	public init(
		headers: [String],
		alignments: [HareMarkdownTableAlignment],
		rows: [[String]]
	) {
		self.headers = headers
		self.alignments = alignments
		self.rows = rows
	}

	/// Stable structural summary key used for deterministic diffing and block identity.
	public var contentKey: String {
		var result = ""
		var estimated = headers.reduce(headers.count) { $0 + $1.utf8.count }
		for row in rows {
			estimated += row.reduce(row.count + 1) { $0 + $1.utf8.count }
		}
		result.reserveCapacity(estimated)
		for (index, cell) in headers.enumerated() {
			if index > 0 { result.append("\u{1F}") }
			result.append(cell)
		}
		for row in rows {
			result.append("\u{1E}")
			for (index, cell) in row.enumerated() {
				if index > 0 { result.append("\u{1F}") }
				result.append(cell)
			}
		}
		return result
	}
}

/// Zero-regex, side-effect-free parser for GFM Markdown pipe tables.
/// Handles escaped pipes (`\|`) and pipes nested inside inline code spans (`` `a|b` ``).
public enum HareMarkdownTableParser {
	/// Returns `true` when `headerLine` and `separatorLine` form a valid GFM table header.
	public static func startsTable(headerLine: String, separatorLine: String) -> Bool {
		guard let headers = parseRow(headerLine),
			parseAlignments(separatorLine, expectedColumns: headers.count) != nil
		else {
			return false
		}
		return true
	}

	/// Parses a GFM table starting at `startIndex` in `lines`, returning the table and the next unread line index.
	public static func parseTable(
		in lines: [String],
		startingAt startIndex: Int
	) -> (table: HareMarkdownTable, nextIndex: Int)? {
		guard startIndex + 1 < lines.count,
			let headers = parseRow(lines[startIndex]),
			let alignments = parseAlignments(lines[startIndex + 1], expectedColumns: headers.count)
		else {
			return nil
		}

		let columnCount = headers.count
		var rows: [[String]] = []
		var index = startIndex + 2

		while index < lines.count {
			let line = lines[index]
			guard line.utf8.contains(0x7C), let rawCells = parseRow(line) else {
				break
			}
			var normalized = rawCells
			if normalized.count < columnCount {
				normalized.append(contentsOf: repeatElement("", count: columnCount - normalized.count))
			} else if normalized.count > columnCount {
				normalized.removeLast(normalized.count - columnCount)
			}
			rows.append(normalized)
			index += 1
		}

		return (HareMarkdownTable(headers: headers, alignments: alignments, rows: rows), index)
	}

	/// Splits a single Markdown pipe-table row into trimmed cells, preserving escaped pipes and inline code spans.
	public static func parseRow(_ line: String) -> [String]? {
		// Fast-reject non-table lines before trimming or scanning characters.
		guard line.utf8.contains(0x7C) else { return nil }
		let trimmed = trimHorizontalWhitespace(line)
		guard !trimmed.isEmpty else { return nil }

		var cells: [String] = []
		var current = ""
		var delimiters = 0
		var inlineFenceLength: Int?
		var index = trimmed.startIndex

		while index < trimmed.endIndex {
			let ch = trimmed[index]

			if ch == "\\" {
				let next = trimmed.index(after: index)
				if next < trimmed.endIndex {
					let escaped = trimmed[next]
					if escaped != "|" {
						current.append("\\")
					}
					current.append(escaped)
					index = trimmed.index(after: next)
					continue
				}
			}

			if ch == "`" {
				var count = 0
				var probe = index
				while probe < trimmed.endIndex, trimmed[probe] == "`" {
					count += 1
					probe = trimmed.index(after: probe)
				}
				if inlineFenceLength == count {
					inlineFenceLength = nil
				} else if inlineFenceLength == nil {
					inlineFenceLength = count
				}
				current.append(contentsOf: trimmed[index..<probe])
				index = probe
				continue
			}

			if ch == "|", inlineFenceLength == nil {
				cells.append(trimHorizontalWhitespaceString(current))
				current.removeAll(keepingCapacity: true)
				delimiters += 1
			} else {
				current.append(ch)
			}
			index = trimmed.index(after: index)
		}

		cells.append(trimHorizontalWhitespaceString(current))
		guard delimiters > 0 else { return nil }

		if trimmed.hasPrefix("|"), cells.first == "" {
			cells.removeFirst()
		}
		if trimmed.hasSuffix("|"), !trimmed.hasSuffix("\\|"), cells.last == "", cells.count > 1 {
			cells.removeLast()
		}
		return cells.isEmpty ? nil : cells
	}

	/// Validates a GFM separator row (e.g. `| :--- | :---: | ---: |`) and returns column alignments.
	public static func parseAlignments(
		_ line: String,
		expectedColumns: Int
	) -> [HareMarkdownTableAlignment]? {
		guard expectedColumns > 0, let cells = parseRow(line), cells.count == expectedColumns else {
			return nil
		}
		var alignments: [HareMarkdownTableAlignment] = []
		alignments.reserveCapacity(expectedColumns)

		for cell in cells {
			let utf8 = cell.utf8
			guard !utf8.isEmpty else { return nil }
			var start = utf8.startIndex
			var end = utf8.endIndex
			let startsColon = utf8[start] == 0x3A
			if startsColon { start = utf8.index(after: start) }
			let endsColon: Bool
			if end > start {
				let lastIdx = utf8.index(before: end)
				if utf8[lastIdx] == 0x3A {
					endsColon = true
					end = lastIdx
				} else {
					endsColon = false
				}
			} else {
				endsColon = false
			}
			guard start < end else { return nil }
			var probe = start
			while probe < end {
				guard utf8[probe] == 0x2D else { return nil }
				probe = utf8.index(after: probe)
			}
			switch (startsColon, endsColon) {
			case (true, true):
				alignments.append(.center)
			case (false, true):
				alignments.append(.trailing)
			default:
				alignments.append(.leading)
			}
		}

		return alignments
	}

	private static func trimHorizontalWhitespace(_ raw: String) -> Substring {
		let utf8 = raw.utf8
		guard let first = utf8.first, let last = utf8.last else { return raw[...] }
		if first > 0x20 && first < 0x7F && last > 0x20 && last < 0x7F {
			return raw[...]
		}
		var start = raw.startIndex
		var end = raw.endIndex
		while start < end, isHorizontalWhitespace(raw[start]) {
			start = raw.index(after: start)
		}
		while end > start {
			let prev = raw.index(before: end)
			guard isHorizontalWhitespace(raw[prev]) else { break }
			end = prev
		}
		return raw[start..<end]
	}

	private static func trimHorizontalWhitespaceString(_ raw: String) -> String {
		let trimmed = trimHorizontalWhitespace(raw)
		return (trimmed.startIndex == raw.startIndex && trimmed.endIndex == raw.endIndex) ? raw : String(trimmed)
	}

	private static func isHorizontalWhitespace(_ ch: Character) -> Bool {
		ch == " " || ch == "\t"
			|| (ch.unicodeScalars.count == 1
				&& CharacterSet.whitespaces.contains(ch.unicodeScalars.first!))
	}
}
