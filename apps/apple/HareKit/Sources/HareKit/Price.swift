import Foundation

public enum Price {
	private static let enUS = Locale(identifier: "en_US")
	private static let standardUSDStyle = FloatingPointFormatStyle<Double>(locale: enUS)
		.grouping(.automatic)
		.precision(.fractionLength(2...2))
	private static let subCentUSDStyle = FloatingPointFormatStyle<Double>(locale: enUS)
		.grouping(.automatic)
		.precision(.fractionLength(2...4))

	/// Integer micro-USD as dollars: 270000 → "$0.27", 1500 → "$0.0015".
	public static func usd(_ microUSD: Int) -> String {
		if microUSD < 0 {
			return "-\(formatPositiveUSD(Double(microUSD.magnitude) / 1_000_000))"
		}
		return formatPositiveUSD(Double(microUSD) / 1_000_000)
	}

	private static func formatPositiveUSD(_ value: Double) -> String {
		let style = value < 0.01 ? subCentUSDStyle : standardUSDStyle
		return "$" + value.formatted(style)
	}

	/// Signed micro-USD as dollars: 270000 → "+$0.27", -1500 → "-$0.0015", 0 → "$0.00".
	public static func signedUsd(_ microUSD: Int) -> String {
		if microUSD > 0 { return "+\(usd(microUSD))" }
		return usd(microUSD)
	}

	/// "$0.60 in · $2.50 out / 1M tokens · 256K context".
	public static func chat(_ model: CatalogModel) -> String {
		var parts: [String] = []
		parts.reserveCapacity(2)
		if let input = model.price["input"], let output = model.price["output"] {
			parts.append("\(usd(input)) in · \(usd(output)) out / 1M tokens")
		}
		if let tokens = model.contextWindow, tokens > 0 {
			if tokens >= 1_000_000 {
				let millions = (Double(tokens) / 100_000).rounded() / 10
				let style = FloatingPointFormatStyle<Double>(locale: .autoupdatingCurrent)
					.grouping(.automatic)
					.precision(.fractionLength(0...1))
				parts.append("\(millions.formatted(style))M context")
			} else {
				parts.append("\(Int((Double(tokens) / 1000).rounded()))K context")
			}
		}
		return parts.joined(separator: " · ")
	}

	/// "$0.015 per 1k characters", or "Price not listed".
	public static func voice(_ model: CatalogModel) -> String {
		let parts = model.price.sorted { $0.key < $1.key }.map { "\(usd($0.value)) \($0.key)" }
		return parts.isEmpty ? "Price not listed" : parts.joined(separator: ", ")
	}
}
