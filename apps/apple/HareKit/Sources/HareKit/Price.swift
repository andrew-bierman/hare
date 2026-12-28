import Foundation

public enum Price {
	/// Integer micro-USD as dollars: 270000 → "$0.27", 1500 → "$0.0015".
	public static func usd(_ microUSD: Int) -> String {
		if microUSD < 0 {
			return "-\(usd(-microUSD))"
		}
		let usd = Double(microUSD) / 1_000_000
		let formatter = NumberFormatter()
		formatter.locale = Locale(identifier: "en_US")
		formatter.numberStyle = .decimal
		formatter.minimumFractionDigits = 2
		formatter.maximumFractionDigits = usd < 0.01 ? 4 : 2
		return "$" + (formatter.string(from: NSNumber(value: usd)) ?? String(usd))
	}

	/// Signed micro-USD as dollars: 270000 → "+$0.27", -1500 → "-$0.0015", 0 → "$0.00".
	public static func signedUsd(_ microUSD: Int) -> String {
		if microUSD > 0 { return "+\(usd(microUSD))" }
		return usd(microUSD)
	}

	/// "$0.60 in · $2.50 out / 1M tokens · 256K context".
	public static func chat(_ model: CatalogModel) -> String {
		var parts: [String] = []
		if let input = model.price["input"], let output = model.price["output"] {
			parts.append("\(usd(input)) in · \(usd(output)) out / 1M tokens")
		}
		if let tokens = model.contextWindow, tokens > 0 {
			parts.append(
				tokens >= 1_000_000
					? "\(NumberFormatter.localizedString(from: NSNumber(value: (Double(tokens) / 100_000).rounded() / 10), number: .decimal))M context"
					: "\(Int((Double(tokens) / 1000).rounded()))K context")
		}
		return parts.joined(separator: " · ")
	}

	/// "$0.015 per 1k characters", or "Price not listed".
	public static func voice(_ model: CatalogModel) -> String {
		let parts = model.price.sorted { $0.key < $1.key }.map { "\(usd($0.value)) \($0.key)" }
		return parts.isEmpty ? "Price not listed" : parts.joined(separator: ", ")
	}
}
