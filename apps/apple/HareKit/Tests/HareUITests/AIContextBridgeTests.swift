import AIElementsSwift
import Foundation
import Testing
@testable import HareUI

#if !os(watchOS) && !os(tvOS)
@Suite("HareUI AIContext and Streaming bridge")
struct AIContextBridgeTests {
	@Test func buildsClampedContextBreakdownAndLevel() {
		let breakdown = hareContextBreakdown(
			system: 1_200,
			history: 12_000,
			tools: 4_800,
			output: 2_000,
			capacity: 100_000
		)
		#expect(breakdown.usedTokens == 20_000)
		#expect(breakdown.remainingTokens == 80_000)
		#expect(breakdown.level == .normal)

		let clamped = hareContextBreakdown(system: -50, history: 95, capacity: 100)
		#expect(clamped.system == 0)
		#expect(clamped.level == .critical)
	}

	@Test func mapsStreamingPhaseFromTurnFlags() {
		#expect(hareStreamingPhase(isWorking: true, isStreaming: false, hasActiveTool: true) == .usingTool)
		#expect(hareStreamingPhase(isWorking: true, isStreaming: true, hasActiveTool: false) == .streaming)
		#expect(hareStreamingPhase(isWorking: true, isStreaming: false, hasActiveTool: false) == .thinking)
		#expect(hareStreamingPhase(isWorking: false, isStreaming: false, hasActiveTool: false) == .completed)
	}

	@MainActor
	@Test func contextMeterCitationAndStreamingIndicatorEquatable() throws {
		let breakdownA = hareContextBreakdown(history: 4_000, tools: 1_000, output: 2_000, capacity: 32_000)
		let breakdownB = hareContextBreakdown(history: 8_000, tools: 1_000, output: 2_000, capacity: 32_000)
		#expect(HareAIContextMeter(breakdown: breakdownA) == HareAIContextMeter(breakdown: breakdownA))
		#expect(HareAIContextMeter(breakdown: breakdownA) != HareAIContextMeter(breakdown: breakdownB))

		let url = try #require(URL(string: "https://example.com/docs"))
		let source = AICitationSource(title: "Docs", url: url, snippet: "Reference guide")
		#expect(HareAIInlineCitation(number: 1, source: source) == HareAIInlineCitation(number: 1, source: source))
		#expect(HareAIInlineCitation(number: 1, source: source) != HareAIInlineCitation(number: 2, source: source))
		#expect(
			HareAIInlineCitation(number: 1, title: "Docs", url: url, snippet: "Reference guide")
				== HareAIInlineCitation(number: 1, source: source)
		)

		let started = Date(timeIntervalSince1970: 1_700_000_000)
		let indicatorA = HareAIStreamingIndicator(phase: .streaming, startedAt: started, detail: "Drafting")
		let indicatorB = HareAIStreamingIndicator(phase: .streaming, startedAt: started, detail: "Drafting")
		let indicatorC = HareAIStreamingIndicator(phase: .usingTool, startedAt: started, detail: "Searching")
		let indicatorFromFlags = HareAIStreamingIndicator(
			isWorking: true,
			isStreaming: true,
			hasActiveTool: false,
			startedAt: started,
			detail: "Drafting"
		)
		#expect(indicatorA == indicatorB)
		#expect(indicatorA == indicatorFromFlags)
		#expect(indicatorA != indicatorC)
	}
}
#endif
