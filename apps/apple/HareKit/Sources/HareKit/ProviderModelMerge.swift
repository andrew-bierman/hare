import Foundation

// MARK: - Live Provider Models & Picker Options

/// One option in a model Picker, in the shape json-render uses (`{value,label,detail}`).
public struct ProviderModelOption: Identifiable, Hashable, Sendable {
	public let id: String
	public let label: String
	public let detail: String?

	public var value: String { id }

	public init(id: String, label: String, detail: String? = nil) {
		self.id = id
		self.label = label
		self.detail = detail
	}

	public init(value: String, label: String, detail: String? = nil) {
		self.init(id: value, label: label, detail: detail)
	}

	/// The json-render Picker option object (`{value,label,detail}`).
	public var specJSON: JSONValue {
		.object([
			"value": .string(id),
			"label": .string(label),
			"detail": detail.map { JSONValue.string($0) } ?? .null,
		])
	}
}

public enum ProviderModelMerge {
	/// Reads json-render Picker options (`{value,label,detail}`), skipping malformed or duplicate ids.
	public static func options(fromSpec specOptions: [JSONValue]) -> [ProviderModelOption] {
		var seen = Set<String>()
		seen.reserveCapacity(specOptions.count)
		var result: [ProviderModelOption] = []
		result.reserveCapacity(specOptions.count)
		for raw in specOptions {
			guard let value = raw["value"]?.string, !value.isEmpty,
				seen.insert(value).inserted
			else { continue }
			let label = raw["label"]?.string ?? value
			let detail = raw["detail"]?.string
			result.append(ProviderModelOption(id: value, label: label, detail: detail))
		}
		return result
	}

	/// Writes options as json-render Picker option objects (`{value,label,detail}`).
	public static func specJSON(_ options: [ProviderModelOption]) -> [JSONValue] {
		options.map(\.specJSON)
	}

	/// Static options first, then live models the static options do not already list. Live models
	/// whose id or label contains `search` (case-insensitive) are kept, capped at `limit` (0 = all).
	/// Each live model's detail is its model id, as in the web picker.
	public static func merge(
		static staticOptions: [ProviderModelOption],
		live: [OrgProviderModelsResponse.ProviderModel],
		search: String = "",
		limit: Int = 50
	) -> [ProviderModelOption] {
		let maxAdded = limit > 0 ? min(limit, live.count) : live.count
		var result: [ProviderModelOption] = []
		result.reserveCapacity(staticOptions.count + maxAdded)
		result.append(contentsOf: staticOptions)

		var seen = Set<String>()
		seen.reserveCapacity(staticOptions.count + maxAdded)
		for option in staticOptions {
			seen.insert(option.id)
		}

		let query = search.trimmingCharacters(in: .whitespacesAndNewlines)
		let queryLowerASCII = asciiLowercasedBytes(query)
		var added = 0
		for model in live {
			let id = trimmedFast(model.id)
			guard !id.isEmpty, !seen.contains(id) else { continue }
			let label = trimmedFast(model.label)
			if !query.isEmpty,
				!matchesCaseInsensitive(id, query: query, queryLowerASCII: queryLowerASCII),
				!matchesCaseInsensitive(label, query: query, queryLowerASCII: queryLowerASCII)
			{
				continue
			}
			if limit > 0, added >= limit { break }
			result.append(ProviderModelOption(id: id, label: label.isEmpty ? id : label, detail: id))
			seen.insert(id)
			added += 1
		}
		return result
	}

	/// Static option ids (the catalog/spec `value`s) first, then unlisted live provider models.
	public static func merge(
		live: [OrgProviderModelsResponse.ProviderModel],
		staticOptions: [String],
		search: String = "",
		limit: Int = 50
	) -> [ProviderModelOption] {
		let staticChoices = staticOptions.map { ProviderModelOption(id: $0, label: $0) }
		return merge(static: staticChoices, live: live, search: search, limit: limit)
	}

	/// Merges live models into json-render Picker option objects; returns objects ready for a Picker.
	public static func merge(
		live: [OrgProviderModelsResponse.ProviderModel],
		staticSpec: [JSONValue],
		search: String = "",
		limit: Int = 50
	) -> [JSONValue] {
		let staticChoices = options(fromSpec: staticSpec)
		return specJSON(merge(static: staticChoices, live: live, search: search, limit: limit))
	}

	public static func mergeSpec(
		staticSpec: [JSONValue],
		live: [OrgProviderModelsResponse.ProviderModel],
		search: String = "",
		limit: Int = 50
	) -> [JSONValue] {
		merge(live: live, staticSpec: staticSpec, search: search, limit: limit)
	}

	private static func trimmedFast(_ raw: String) -> String {
		let utf8 = raw.utf8
		guard let first = utf8.first, let last = utf8.last else { return "" }
		if first > 0x20 && first < 0x7F && last > 0x20 && last < 0x7F {
			return raw
		}
		return raw.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private static func asciiLowercasedBytes(_ raw: String) -> [UInt8]? {
		let utf8 = raw.utf8
		var bytes: [UInt8] = []
		bytes.reserveCapacity(utf8.count)
		for b in utf8 {
			guard b < 0x80 else { return nil }
			bytes.append((b >= 0x41 && b <= 0x5A) ? (b + 0x20) : b)
		}
		return bytes
	}

	private static func matchesCaseInsensitive(
		_ haystack: String, query: String, queryLowerASCII: [UInt8]?
	) -> Bool {
		if let needle = queryLowerASCII {
			let utf8 = haystack.utf8
			let needleCount = needle.count
			guard needleCount > 0 else { return true }
			guard utf8.count >= needleCount else { return false }
			if let matched = utf8.withContiguousStorageIfAvailable({ buffer -> Bool in
				let lastStart = buffer.count - needleCount
				let firstByte = needle[0]
				var i = 0
				while i <= lastStart {
					let b = buffer[i]
					let lower = (b >= 0x41 && b <= 0x5A) ? (b + 0x20) : b
					if lower == firstByte {
						var j = 1
						while j < needleCount {
							let hb = buffer[i + j]
							let hLower = (hb >= 0x41 && hb <= 0x5A) ? (hb + 0x20) : hb
							if hLower != needle[j] { break }
							j += 1
						}
						if j == needleCount { return true }
					}
					i += 1
				}
				return false
			}) {
				return matched
			}
		}
		return haystack.range(of: query, options: .caseInsensitive) != nil
	}
}

/// Builds the model picker options from static spec option ids plus live provider models.
public func orgModelPickerOptions(
	live: [OrgProviderModelsResponse.ProviderModel],
	staticOptions: [String] = [],
	search: String = "",
	limit: Int = 50
) -> [ProviderModelOption] {
	ProviderModelMerge.merge(live: live, staticOptions: staticOptions, search: search, limit: limit)
}
