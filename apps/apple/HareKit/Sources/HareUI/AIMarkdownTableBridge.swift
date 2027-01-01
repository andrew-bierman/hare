import AIElementsSwift
import SwiftUI

#if !os(watchOS) && !os(tvOS)
/// Shows a parsed Markdown table with the library's table.
public struct HareAIMarkdownTable: View, Equatable {
	private let table: HareMarkdownTable
	private let inline: (String) -> AttributedString

	public init(table: HareMarkdownTable, inline: @escaping (String) -> AttributedString) {
		self.table = table
		self.inline = inline
	}

	nonisolated public static func == (lhs: Self, rhs: Self) -> Bool {
		lhs.table == rhs.table
	}

	public var body: some View {
		AIMarkdownTable(
			rows: ([table.headers] + table.rows).map { $0.map(inline) },
			alignments: table.alignments.map { alignment in
				switch alignment {
				case .leading: .leading
				case .center: .center
				case .trailing: .trailing
				}
			}
		)
	}
}
#endif
