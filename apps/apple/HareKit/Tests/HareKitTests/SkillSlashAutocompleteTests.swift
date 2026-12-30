import Foundation
import Testing

@testable import HareKit

struct SkillSlashAutocompleteTests {
	@Test func matchesSlashQueryAtTheEndOfTheText() throws {
		let match = try #require(
			SkillSlashAutocomplete.match(in: "hello /tri", caretUTF16Offset: 10))
		#expect(match.query == "tri")
		#expect(match.range == 6..<10)
	}

	@Test func matchesQueryWhenCaretIsBeforeTrailingText() throws {
		let text = "please /week now"
		let match = try #require(
			SkillSlashAutocomplete.match(in: text, caretUTF16Offset: 12))
		#expect(match.query == "week")
		#expect(match.range == 7..<12)
	}

	@Test func matchesMidTokenWithTheWholeTokenRangeAndTypedQuery() throws {
		// Caret after "/we" in "please /week now": range covers the whole "/week" token so replacing it
		// never leaves the remaining "ek" behind.
		let match = try #require(
			SkillSlashAutocomplete.match(in: "please /week now", caretUTF16Offset: 10))
		#expect(match.query == "we")
		#expect(match.range == 7..<12)
	}

	@Test func matchesSecondSlashTokenAtCaret() throws {
		let match = try #require(
			SkillSlashAutocomplete.match(in: "first /one then /two", caretUTF16Offset: 20))
		#expect(match.query == "two")
		#expect(match.range == 16..<20)
	}

	@Test func matchesEmptyQueryForBareSlash() throws {
		let bare = try #require(SkillSlashAutocomplete.match(in: "/", caretUTF16Offset: 1))
		#expect(bare.query == "")
		#expect(bare.range == 0..<1)

		let afterText = try #require(SkillSlashAutocomplete.match(in: "hello /", caretUTF16Offset: 7))
		#expect(afterText.query == "")
		#expect(afterText.range == 6..<7)

		let beforeSpace = try #require(SkillSlashAutocomplete.match(in: "hello / ", caretUTF16Offset: 7))
		#expect(beforeSpace.query == "")
		#expect(beforeSpace.range == 6..<7)

		#expect(SkillSlashAutocomplete.match(in: "hello / ", caretUTF16Offset: 8) == nil)
	}

	@Test func matchesAfterWhitespaceBoundaries() throws {
		let leading = try #require(SkillSlashAutocomplete.match(in: " /tri", caretUTF16Offset: 5))
		#expect(leading.query == "tri")
		#expect(leading.range == 1..<5)

		let newline = try #require(SkillSlashAutocomplete.match(in: "line one\n/tri", caretUTF16Offset: 13))
		#expect(newline.query == "tri")
		#expect(newline.range == 9..<13)

		let tab = try #require(SkillSlashAutocomplete.match(in: "a\t/tri", caretUTF16Offset: 6))
		#expect(tab.query == "tri")
		#expect(tab.range == 2..<6)

		let punctuation = try #require(SkillSlashAutocomplete.match(in: "hi, /tri", caretUTF16Offset: 8))
		#expect(punctuation.query == "tri")
		#expect(punctuation.range == 4..<8)
	}

	@Test func rejectsMidWordMentionsAndPaths() {
		// A slash inside a word or email-like token is not a command.
		#expect(SkillSlashAutocomplete.match(in: "mail ada/wee", caretUTF16Offset: 12) == nil)
		#expect(SkillSlashAutocomplete.match(in: "foo/bar", caretUTF16Offset: 7) == nil)
		#expect(SkillSlashAutocomplete.match(in: "hi,/tri", caretUTF16Offset: 7) == nil)
		// Nested slashes look like filesystem or API paths, not `/slug` skills.
		#expect(SkillSlashAutocomplete.match(in: "/a/b", caretUTF16Offset: 4) == nil)
		#expect(SkillSlashAutocomplete.match(in: "run /etc/hosts", caretUTF16Offset: 15) == nil)
		#expect(SkillSlashAutocomplete.match(in: "//tri", caretUTF16Offset: 5) == nil)
	}

	@Test func rejectsWhenCaretIsOnOrAfterWhitespace() {
		#expect(SkillSlashAutocomplete.match(in: "/weekly status", caretUTF16Offset: 14) == nil)
		#expect(SkillSlashAutocomplete.match(in: "hello ", caretUTF16Offset: 6) == nil)
		#expect(SkillSlashAutocomplete.match(in: "hello /week ", caretUTF16Offset: 13) == nil)
		#expect(SkillSlashAutocomplete.match(in: "/weekly", caretUTF16Offset: 0) == nil)
	}

	@Test func handlesOutOfRangeCaretOffsets() throws {
		#expect(SkillSlashAutocomplete.match(in: "", caretUTF16Offset: 0) == nil)
		#expect(SkillSlashAutocomplete.match(in: "", caretUTF16Offset: 5) == nil)
		#expect(SkillSlashAutocomplete.match(in: "/tri", caretUTF16Offset: -3) == nil)
		#expect(SkillSlashAutocomplete.match(in: "/tri", caretUTF16Offset: 0) == nil)

		let clampedEnd = try #require(SkillSlashAutocomplete.match(in: "/tri", caretUTF16Offset: 100))
		#expect(clampedEnd.query == "tri")
		#expect(clampedEnd.range == 0..<4)

		// Past the end after whitespace: clamped onto the whitespace, so there is no token.
		#expect(SkillSlashAutocomplete.match(in: "/tri ", caretUTF16Offset: 100) == nil)
	}

	@Test func lowercasesTheQuery() throws {
		let match = try #require(SkillSlashAutocomplete.match(in: "/WeeK", caretUTF16Offset: 5))
		#expect(match.query == "week")
		#expect(match.range == 0..<5)
	}

	@Test func usesUTF16OffsetsForNonBMPText() throws {
		let text = "😀 /tri"
		// The emoji is two UTF-16 code units, so the slash is at offset 3 and the token spans 3..<7.
		#expect(text.utf16.count == 7)
		let match = try #require(SkillSlashAutocomplete.match(in: text, caretUTF16Offset: 7))
		#expect(match.query == "tri")
		#expect(match.range == 3..<7)

		// Offsets that split the emoji's surrogate pair are safe and do not match.
		#expect(SkillSlashAutocomplete.match(in: text, caretUTF16Offset: 1) == nil)
		#expect(SkillSlashAutocomplete.match(in: text, caretUTF16Offset: 2) == nil)
	}

	@Test func matchesAfterUnicodeWhitespaceAndLongPrefix() throws {
		let nbsp = try #require(
			SkillSlashAutocomplete.match(in: "hi\u{00A0}/tri", caretUTF16Offset: 7))
		#expect(nbsp.query == "tri")
		#expect(nbsp.range == 3..<7)

		let prefix = String(repeating: "word ", count: 200)
		let text = prefix + "/deploy now"
		let slashOffset = prefix.utf16.count
		let match = try #require(
			SkillSlashAutocomplete.match(in: text, caretUTF16Offset: slashOffset + 4))
		#expect(match.query == "dep")
		#expect(match.range == slashOffset..<(slashOffset + 7))
	}
}
