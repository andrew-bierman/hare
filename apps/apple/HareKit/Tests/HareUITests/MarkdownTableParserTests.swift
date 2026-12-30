import Testing
@testable import HareUI

@Suite("HareMarkdownTableParser")
struct HareMarkdownTableParserTests {
	@Test func parsesAlignedTableWithEscapedAndCodePipes() throws {
		let lines = [
			"| Name | Expression | Count |",
			"| :--- | :---: | ---: |",
			"| Alpha | `a | b` | 12 |",
			"| Beta \\| Two | plain | 7 | extra |",
			"| Short |",
			"",
			"Trailing prose",
		]
		#expect(HareMarkdownTableParser.startsTable(headerLine: lines[0], separatorLine: lines[1]))
		let parsed = try #require(HareMarkdownTableParser.parseTable(in: lines, startingAt: 0))
		#expect(parsed.nextIndex == 5)
		#expect(parsed.table.headers == ["Name", "Expression", "Count"])
		#expect(parsed.table.alignments == [.leading, .center, .trailing])
		#expect(parsed.table.rows == [
			["Alpha", "`a | b`", "12"],
			["Beta | Two", "plain", "7"],
			["Short", "", ""],
		])
		#expect(
			parsed.table.contentKey
				== "Name\u{1F}Expression\u{1F}Count\u{1E}Alpha\u{1F}`a | b`\u{1F}12\u{1E}Beta | Two\u{1F}plain\u{1F}7\u{1E}Short\u{1F}\u{1F}"
		)
	}

	@Test func fastRejectsLinesWithoutPipesAndInvalidSeparators() {
		#expect(HareMarkdownTableParser.parseRow("Plain prose without any pipe") == nil)
		#expect(HareMarkdownTableParser.parseRow("   ") == nil)
		#expect(!HareMarkdownTableParser.startsTable(headerLine: "| A | B |", separatorLine: "| --- |"))
		#expect(!HareMarkdownTableParser.startsTable(headerLine: "| A | B |", separatorLine: "| : | --- |"))
		#expect(!HareMarkdownTableParser.startsTable(headerLine: "| A | B |", separatorLine: "| -x- | --- |"))
	}
}
