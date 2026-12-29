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
		var parts: [String] = []
		parts.reserveCapacity(1 + rows.count)
		parts.append(headers.joined(separator: "\u{1F}"))
		for row in rows {
			parts.append(row.joined(separator: "\u{1F}"))
		}
		return parts.joined(separator: "\u{1E}")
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
			let trimmed = lines[index].trimmingCharacters(in: .whitespaces)
			guard !trimmed.isEmpty, let rawCells = parseRow(lines[index]) else {
				break
			}
			var normalized = rawCells
			if normalized.count < columnCount {
				normalized.append(contentsOf: repeatElement("", count: columnCount - normalized.count))
			} else if normalized.count > columnCount {
				normalized = Array(normalized.prefix(columnCount))
			}
			rows.append(normalized)
			index += 1
		}

		return (HareMarkdownTable(headers: headers, alignments: alignments, rows: rows), index)
	}

	/// Splits a single Markdown pipe-table row into trimmed cells, preserving escaped pipes and inline code spans.
	public static func parseRow(_ line: String) -> [String]? {
		let trimmed = line.trimmingCharacters(in: .whitespaces)
		guard trimmed.contains("|") else { return nil }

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
				cells.append(current.trimmingCharacters(in: .whitespaces))
				current.removeAll(keepingCapacity: true)
				delimiters += 1
			} else {
				current.append(ch)
			}
			index = trimmed.index(after: index)
		}

		cells.append(current.trimmingCharacters(in: .whitespaces))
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

		for raw in cells {
			let cell = raw.trimmingCharacters(in: .whitespaces)
			guard !cell.isEmpty else { return nil }

			let startsColon = cell.hasPrefix(":")
			let endsColon = cell.hasSuffix(":")
			var body = cell[...]
			if startsColon { body = body.dropFirst() }
			if endsColon, !body.isEmpty { body = body.dropLast() }

			guard !body.isEmpty, body.allSatisfy({ $0 == "-" }) else {
				return nil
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
}
