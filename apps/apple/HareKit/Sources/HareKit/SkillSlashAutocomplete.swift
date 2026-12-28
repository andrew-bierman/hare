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
		let units = Array(text.utf16)
		let length = units.count
		guard length > 0, caretUTF16Offset > 0 else { return nil }
		let caret = min(caretUTF16Offset, length)
		guard caret > 0, !isWhitespace(units[caret - 1]) else { return nil }

		var start = caret
		while start > 0, !isWhitespace(units[start - 1]) {
			start -= 1
		}
		guard units[start] == slash else { return nil }

		var end = caret
		while end < length, !isWhitespace(units[end]) {
			end += 1
		}
		let token = units[(start + 1)..<end]
		guard !token.contains(slash) else { return nil }

		let query = String(decoding: units[(start + 1)..<caret], as: UTF16.self).lowercased()
		return SkillSlashMatch(query: query, range: start..<end)
	}

	private static let slash: UInt16 = 0x2F

	private static func isWhitespace(_ unit: UInt16) -> Bool {
		guard let scalar = Unicode.Scalar(unit) else { return false }
		return CharacterSet.whitespacesAndNewlines.contains(scalar)
	}
}
