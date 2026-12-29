import Foundation

/// Status of an agent's memory draft against its token budget.
public enum MemoryBudgetStatus: String, Sendable, Equatable {
	case ok
	case near
	case over
}

/// Token budget estimate for a member's agent memory, matching `apps/web/src/lib/memory-budget.ts`.
public struct MemoryBudget: Sendable, Equatable {
	public static let defaultMaxTokens = 4_000
	public static let charsPerToken = 4
	public static let nearBudgetRatio = 0.8

	public let estimatedTokens: Int
	public let maxTokens: Int
	public let ratio: Double
	public let percent: Int
	public let status: MemoryBudgetStatus
	public let overByTokens: Int

	public static func estimateTokens(in text: String) -> Int {
		guard !text.isEmpty else { return 0 }
		return (text.count + charsPerToken - 1) / charsPerToken
	}

	public static func state(for text: String, maxTokens: Int? = nil) -> MemoryBudget {
		let max = maxTokens.flatMap { $0 > 0 ? $0 : nil } ?? defaultMaxTokens
		let estimated = estimateTokens(in: text)
		let rawRatio = Double(estimated) / Double(max)
		let ratio = min(1, rawRatio)
		let percent = Int((rawRatio * 100).rounded())
		let status: MemoryBudgetStatus =
			if estimated > max {
				.over
			} else if rawRatio >= nearBudgetRatio {
				.near
			} else {
				.ok
			}
		return MemoryBudget(
			estimatedTokens: estimated,
			maxTokens: max,
			ratio: ratio,
			percent: percent,
			status: status,
			overByTokens: Swift.max(0, estimated - max)
		)
	}
}
