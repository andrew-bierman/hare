import Foundation
import Testing
@testable import HareKit

@Suite("MemoryBudget")
struct MemoryBudgetTests {
	@Test func estimatesEmptyAndCharCeiling() {
		#expect(MemoryBudget.estimateTokens(in: "") == 0)
		#expect(MemoryBudget.estimateTokens(in: "a") == 1)
		#expect(MemoryBudget.estimateTokens(in: "abcd") == 1)
		#expect(MemoryBudget.estimateTokens(in: "abcde") == 2)
	}

	@Test func computesOkNearAndOverStates() {
		let ok = MemoryBudget.state(for: "hello", maxTokens: 100)
		#expect(ok.estimatedTokens == 2)
		#expect(ok.maxTokens == 100)
		#expect(ok.percent == 2)
		#expect(ok.status == .ok)
		#expect(ok.overByTokens == 0)

		let near = MemoryBudget.state(for: String(repeating: "a", count: 320), maxTokens: 100)
		#expect(near.estimatedTokens == 80)
		#expect(near.percent == 80)
		#expect(near.status == .near)
		#expect(near.overByTokens == 0)

		let over = MemoryBudget.state(for: String(repeating: "a", count: 440), maxTokens: 100)
		#expect(over.estimatedTokens == 110)
		#expect(over.ratio == 1)
		#expect(over.percent == 110)
		#expect(over.status == .over)
		#expect(over.overByTokens == 10)
	}

	@Test func fallsBackToDefaultBudgetWhenMaxIsNonPositiveOrNil() {
		let nilMax = MemoryBudget.state(for: "hi", maxTokens: nil)
		let zeroMax = MemoryBudget.state(for: "hi", maxTokens: 0)
		let negativeMax = MemoryBudget.state(for: "hi", maxTokens: -50)
		#expect(nilMax.maxTokens == MemoryBudget.defaultMaxTokens)
		#expect(zeroMax.maxTokens == MemoryBudget.defaultMaxTokens)
		#expect(negativeMax.maxTokens == MemoryBudget.defaultMaxTokens)

		let exactFull = MemoryBudget.state(for: String(repeating: "a", count: 400), maxTokens: 100)
		#expect(exactFull.percent == 100)
		#expect(exactFull.ratio == 1)
		#expect(exactFull.status == .near)
		#expect(exactFull.overByTokens == 0)
	}
}
