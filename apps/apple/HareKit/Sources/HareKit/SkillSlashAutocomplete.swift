import Foundation

/// A `/slug` skill autocomplete candidate found at the composer caret.
public struct SkillSlashMatch: Equatable, Hashable, Sendable {
	/// Lowercased text after `/` up to the caret; empty for a bare `/`.
	public let query: String
	/// UTF-16 offsets of the whole `/token` containing the caret, from the slash through the token's end
	/// (up to whitespace or the end of the text). Replacing this range avoids leaving a partial token behind.
	public let range: Range<Int>

	public init(query: String, range: Range<Int>) {
		self.query = query
		self.range = range
	}
}

/// Finds the `/slug` token being typed at a chat composer's caret.
public enum SkillSlashAutocomplete {
	/// Matches a slash skill token at `caretUTF16Offset` in `text`.
	///
	/// A token only matches when its `/` starts the token (start of text or after whitespace), the token
	/// contains no second slash (so paths like `/etc/hosts` or `/api/v1` never trigger), and the caret is
	/// on or inside the token. The caret is clamped to the text's UTF-16 bounds so out-of-range offsets are safe.
	public static func match(in text: String, caretUTF16Offset: Int) -> SkillSlashMatch? {
		let utf16 = text.utf16
		let length = utf16.count
		guard length > 0, caretUTF16Offset > 0 else { return nil }
		let caretOffset = min(caretUTF16Offset, length)
		let caretIndex = utf16.index(utf16.startIndex, offsetBy: caretOffset)
		let beforeCaret = utf16.index(before: caretIndex)
		guard !isWhitespace(utf16[beforeCaret]) else { return nil }

		var startIndex = beforeCaret
		var startOffset = caretOffset - 1
		while startOffset > 0 {
			let prev = utf16.index(before: startIndex)
			if isWhitespace(utf16[prev]) { break }
			startIndex = prev
			startOffset -= 1
		}
		guard utf16[startIndex] == slash else { return nil }

		let afterSlash = utf16.index(after: startIndex)
		var cursor = afterSlash
		while cursor < caretIndex {
			if utf16[cursor] == slash { return nil }
			cursor = utf16.index(after: cursor)
		}

		var endIndex = caretIndex
		var endOffset = caretOffset
		while endIndex < utf16.endIndex {
			let unit = utf16[endIndex]
			if isWhitespace(unit) { break }
			if unit == slash { return nil }
			endIndex = utf16.index(after: endIndex)
			endOffset += 1
		}

		let query =
			afterSlash == caretIndex
			? ""
			: String(decoding: utf16[afterSlash..<caretIndex], as: UTF16.self).lowercased()
		return SkillSlashMatch(query: query, range: startOffset..<endOffset)
	}

	private static let slash: UInt16 = 0x2F

	private static func isWhitespace(_ unit: UInt16) -> Bool {
		if unit <= 0x7F {
			return unit == 0x20 || (unit >= 0x09 && unit <= 0x0D)
		}
		guard let scalar = Unicode.Scalar(unit) else { return false }
		return scalar.properties.isWhitespace
	}
}
