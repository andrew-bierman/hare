import AIElementsSwift
import HareKit
import SwiftUI
import Testing
@testable import HareUI

#if !os(watchOS) && !os(tvOS)
@Suite("HareUI AIElementsSwift bridge")
struct AIElementsBridgeTests {
	@Test func mapsToolStatesToAIToolState() {
		#expect(hareToolState(for: "input-streaming") == .running)
		#expect(hareToolState(for: "input-available") == .running)
		#expect(hareToolState(for: "approval-responded") == .running)
		#expect(hareToolState(for: "approval-requested") == .pending)
		#expect(hareToolState(for: "output-available") == .completed)
		#expect(hareToolState(for: "output-error") == .failed)
		#expect(hareToolState(for: "output-denied") == .cancelled)
		#expect(hareToolState(for: "unknown-state") == .pending)
	}

	@Test func mapsReasoningStateFromStreamingAndText() {
		#expect(hareReasoningState(isStreaming: true, hasText: false) == .waiting)
		#expect(hareReasoningState(isStreaming: true, hasText: true) == .streaming)
		#expect(hareReasoningState(isStreaming: false, hasText: true) == .completed)
		#expect(hareReasoningState(isStreaming: false, hasText: false) == .completed)
	}

	@MainActor
	@Test func bridgeViewsInstantiateWithHareTheme() throws {
		let json: JSONValue = .object([
			"type": .string("tool-web_search"),
			"toolCallId": .string("call_1"),
			"state": .string("output-available"),
			"input": .object(["query": .string("hare")]),
			"output": .object(["ok": .bool(true)]),
		])
		guard case .tool(let part) = UIPart(json) else {
			Issue.record("Expected .tool part")
			return
		}
		_ = HareAIToolCard(part: part, inputText: "{\"query\":\"hare\"}", outputText: "{\"ok\":true}")
		_ = HareAIReasoningDisclosure(summary: "Checked docs", isStreaming: false, elapsedSeconds: 1.2)
		_ = HareAIReasoningDisclosure(summary: "", isStreaming: true, elapsedSeconds: nil)
		_ = Text("Themed").hareAIElementsTheme()
	}

	@Test func hareAIElementsThemeMapsDesignTokens() {
		let theme = HareAIElementsTheme.standard
		#expect(theme.surface == HareColors.secondaryBackground)
		#expect(theme.accent == HareColors.accent)
		#expect(theme.muted == HareColors.secondaryLabel)
		#expect(theme.glassCornerRadius == HareRadius.lg)

		let palette = HareAIElementsTheme.codePalette
		#expect(palette.string == HareColors.success)
		#expect(palette.comment == HareColors.secondaryLabel)
		#expect(palette.number == HareColors.warning)
		#expect(palette.plain == HareColors.label)
	}

	@Test func mapsFenceTagsToAICodeLanguage() {
		#expect(hareCodeLanguage(for: "swift") == .swift)
		#expect(hareCodeLanguage(for: "  SWIFT title=App.swift ") == .swift)
		#expect(hareCodeLanguage(for: "ts") == .typescript)
		#expect(hareCodeLanguage(for: "tsx") == .typescript)
		#expect(hareCodeLanguage(for: "javascript") == .typescript)
		#expect(hareCodeLanguage(for: "py") == .python)
		#expect(hareCodeLanguage(for: "python3") == .python)
		#expect(hareCodeLanguage(for: "jsonc") == .json)
		#expect(hareCodeLanguage(for: "zsh") == .bash)
		#expect(hareCodeLanguage(for: "golang") == .go)
		#expect(hareCodeLanguage(for: "sql") == .plainText)
		#expect(hareCodeLanguage(for: nil) == .plainText)
		#expect(hareCodeLanguage(for: "   ") == .plainText)
	}

	@Test func resolvesCodeBlockTitleOnlyForUnknownLanguageTags() {
		#expect(hareCodeBlockTitle(for: "swift", resolvedLanguage: .swift) == nil)
		#expect(hareCodeBlockTitle(for: "tsx", resolvedLanguage: .typescript) == nil)
		#expect(hareCodeBlockTitle(for: "plaintext", resolvedLanguage: .plainText) == nil)
		#expect(hareCodeBlockTitle(for: "text", resolvedLanguage: .plainText) == nil)
		#expect(hareCodeBlockTitle(for: "txt", resolvedLanguage: .plainText) == nil)
		#expect(hareCodeBlockTitle(for: "sql", resolvedLanguage: .plainText) == "sql")
		#expect(hareCodeBlockTitle(for: "yaml title=config.yml", resolvedLanguage: .plainText) == "yaml")
	}

	@MainActor
	@Test func hareAICodeBlockEquatableAndInstantiation() {
		let a = HareAICodeBlock(code: "let x = 1", languageTag: "swift")
		let b = HareAICodeBlock(code: "let x = 1", languageTag: "swift")
		let c = HareAICodeBlock(code: "let x = 2", languageTag: "swift")
		let d = HareAICodeBlock(code: "let x = 1", languageTag: "ts", showsLineNumbers: true)
		#expect(a == b)
		#expect(a != c)
		#expect(a != d)
	}

	@MainActor
	@Test func defaultPromptSuggestionsAndBarEquality() {
		let named = hareDefaultPromptSuggestions(agentName: "Assistant")
		#expect(named.count == 3)
		#expect(named.first?.prompt.contains("Assistant") == true)

		let fallback = hareDefaultPromptSuggestions(agentName: "   ")
		#expect(fallback.first?.prompt.contains("this agent") == true)

		let barA = HareAISuggestionsBar(suggestions: named, layout: .wrapping) { _ in }
		let barB = HareAISuggestionsBar(suggestions: named, layout: .wrapping) { _ in }
		let barC = HareAISuggestionsBar(suggestions: named, layout: .horizontal) { _ in }
		#expect(barA == barB)
		#expect(barA != barC)
	}
}
#endif

@Suite("HareUI Markdown table parser")
struct MarkdownTableParserTests {
	@Test func parsesAlignedGFMTableWithEscapedAndCodePipes() {
		let lines = [
			"| Name | Expression | Amount |",
			"| :--- | :---: | ---: |",
			"| Alpha | `a | b` | $12.50 |",
			"| Beta \\| Two | ok | $4.00 |",
			"After paragraph",
		]
		let parsed = HareMarkdownTableParser.parseTable(in: lines, startingAt: 0)
		#expect(parsed != nil)
		#expect(parsed?.nextIndex == 4)
		#expect(parsed?.table.headers == ["Name", "Expression", "Amount"])
		#expect(parsed?.table.alignments == [.leading, .center, .trailing])
		#expect(parsed?.table.rows == [
			["Alpha", "`a | b`", "$12.50"],
			["Beta | Two", "ok", "$4.00"],
		])
	}

	@Test func normalizesRaggedRowsAndRejectsInvalidSeparators() {
		let lines = [
			"Key | Value",
			"--- | ---",
			"OnlyOne |",
			"A | B | Extra",
		]
		let parsed = HareMarkdownTableParser.parseTable(in: lines, startingAt: 0)
		#expect(parsed?.table.rows == [
			["OnlyOne", ""],
			["A", "B"],
		])

		let invalid = [
			"| A | B |",
			"| not-a-sep | --- |",
		]
		#expect(HareMarkdownTableParser.parseTable(in: invalid, startingAt: 0) == nil)
		#expect(!HareMarkdownTableParser.startsTable(headerLine: invalid[0], separatorLine: invalid[1]))
	}
}
