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
	}
}
#endif
