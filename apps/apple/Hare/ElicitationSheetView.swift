import Accessibility
import HareKit
import HareUI
import SwiftUI

/// Native SwiftUI sheet presenting pending MCP elicitation prompts (`elicitation/create`) — form or URL mode.
struct ElicitationSheetView: View {
	let session: ChatSession
	@Environment(\.dismiss) private var dismiss
	@Environment(\.openURL) private var openURL
	@State private var busyPromptID: String?
	@State private var submitError: String?

	var body: some View {
		NavigationStack {
			Form {
				ForEach(session.elicitations) { prompt in
					ElicitationPromptSection(
						prompt: prompt,
						isBusy: busyPromptID != nil,
						onOpenURL: { url in openURL(url) },
						onAnswer: { action, content in
							submit(prompt: prompt, action: action, content: content)
						}
					)
				}
			}
			.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
			.frame(maxWidth: .infinity)
			.overlay {
				if session.elicitations.isEmpty {
					ContentUnavailableView(
						"No Pending Questions",
						systemImage: "checkmark.circle",
						description: Text("All app prompts have been answered.")
					)
				}
			}
			.navigationTitle(session.elicitations.count == 1 ? "App Question" : "App Questions")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .confirmationAction) {
					Button("Done") { dismiss() }
						.accessibilityHint("Closes app questions")
				}
			}
			.duoDisablesVerticalToolbar()
			.hareSensoryFeedback(.error, trigger: submitError)
			.alert(
				"Could Not Send Answer",
				isPresented: Binding(
					get: { submitError != nil },
					set: { if !$0 { submitError = nil } }
				)
			) {
				Button("OK", role: .cancel) { submitError = nil }
			} message: {
				Text(submitError ?? "")
			}
			.onChange(of: session.elicitations.isEmpty) { _, isEmpty in
				if isEmpty { dismiss() }
			}
		}
		#if os(macOS)
			.frame(minWidth: 440, minHeight: 360)
		#endif
	}

	private func submit(prompt: ElicitationPrompt, action: ElicitationAction, content: [String: JSONValue]?) {
		guard busyPromptID == nil else { return }
		busyPromptID = prompt.id
		Task {
			defer { busyPromptID = nil }
			do {
				try await session.answerElicitation(id: prompt.id, action: action, content: content)
				submitError = nil
			} catch {
				submitError = error.localizedDescription
				AccessibilityNotification.Announcement(error.localizedDescription).post()
			}
		}
	}
}

private struct ElicitationPromptSection: View {
	let prompt: ElicitationPrompt
	let isBusy: Bool
	let onOpenURL: (URL) -> Void
	let onAnswer: (ElicitationAction, [String: JSONValue]?) -> Void

	@State private var draft: [String: ElicitationDraftValue]
	@State private var validationMessage: String?

	init(
		prompt: ElicitationPrompt,
		isBusy: Bool,
		onOpenURL: @escaping (URL) -> Void,
		onAnswer: @escaping (ElicitationAction, [String: JSONValue]?) -> Void
	) {
		self.prompt = prompt
		self.isBusy = isBusy
		self.onOpenURL = onOpenURL
		self.onAnswer = onAnswer
		if case .form(_, let fields) = prompt.mode {
			_draft = State(initialValue: ElicitationDraft.initial(for: fields))
		} else {
			_draft = State(initialValue: [:])
		}
	}

	var body: some View {
		Section {
			Text(prompt.message)
				.font(HareTypography.body)
				.fixedSize(horizontal: false, vertical: true)

			switch prompt.mode {
			case .url(_, let rawURL):
				urlContent(rawURL: rawURL)
			case .form(_, let fields):
				formContent(fields: fields)
			}
		} header: {
			Label("\(prompt.server) is asking", systemImage: "questionmark.bubble")
		} footer: {
			if case .form = prompt.mode {
				Text("Your answer goes to \(prompt.server). Don't enter passwords, keys or card numbers.")
			}
		}
	}

	@ViewBuilder
	private func urlContent(rawURL: String) -> some View {
		let validURL = prompt.httpsURL
		let host = validURL?.host ?? "an invalid address"
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			Text("Opens \(host)")
				.font(HareTypography.subheadline.weight(.medium))
			Text(rawURL)
				.font(HareTypography.caption)
				.foregroundStyle(.secondary)
				.textSelection(.enabled)
		}
		HStack {
			Button("Decline", systemImage: "xmark", role: .destructive) {
				onAnswer(.decline, nil)
			}
			.buttonStyle(.bordered)
			.disabled(isBusy)
			.accessibilityHint("Declines this request from \(prompt.server).")

			Spacer()

			Button("Open Page", systemImage: "safari") {
				guard let validURL else { return }
				onOpenURL(validURL)
				onAnswer(.accept, nil)
			}
			.buttonStyle(.borderedProminent)
			.disabled(isBusy || validURL == nil)
			.accessibilityHint("Opens \(host) in your browser and accepts.")
		}
	}

	@ViewBuilder
	private func formContent(fields: [ElicitationField]) -> some View {
		ForEach(fields) { field in
			fieldControl(field)
		}

		if let validationMessage {
			HareInlineErrorView(validationMessage)
		}

		HStack {
			Button("Decline", systemImage: "xmark", role: .destructive) {
				validationMessage = nil
				onAnswer(.decline, nil)
			}
			.buttonStyle(.bordered)
			.disabled(isBusy)
			.accessibilityHint("Declines this request from \(prompt.server).")

			Spacer()

			Button("Send", systemImage: "paperplane") {
				if let problem = ElicitationDraft.validationError(fields: fields, draft: draft) {
					validationMessage = problem
					AccessibilityNotification.Announcement(problem).post()
					return
				}
				validationMessage = nil
				let content = ElicitationDraft.content(fields: fields, draft: draft)
				onAnswer(.accept, content)
			}
			.buttonStyle(.borderedProminent)
			.disabled(isBusy)
			.accessibilityHint("Submits your answer to \(prompt.server).")
		}
	}

	@ViewBuilder
	private func fieldControl(_ field: ElicitationField) -> some View {
		let title = field.required ? field.label : "\(field.label) (optional)"
		VStack(alignment: .leading, spacing: 6) {
			switch field.kind {
			case .boolean:
				Toggle(title, isOn: boolBinding(for: field.key))
			case .select(let options, _):
				Picker(title, selection: textBinding(for: field.key)) {
					Text("Choose…").tag("")
					ForEach(options) { option in
						Text(option.label).tag(option.value)
					}
				}
			case .multiselect(let options, _, _, _):
				Text(title)
					.font(.subheadline.weight(.medium))
				ForEach(options) { option in
					Toggle(option.label, isOn: multiselectBinding(for: field.key, option: option.value))
				}
			case .number(let minimum, _, _):
				Text(title)
					.font(.subheadline.weight(.medium))
				TextField(field.label, text: textBinding(for: field.key))
					#if os(iOS)
						.keyboardType((minimum ?? -1) >= 0 ? .decimalPad : .numbersAndPunctuation)
					#endif
			case .integer(let minimum, _, _):
				Text(title)
					.font(.subheadline.weight(.medium))
				TextField(field.label, text: textBinding(for: field.key))
					#if os(iOS)
						.keyboardType((minimum ?? -1) >= 0 ? .numberPad : .numbersAndPunctuation)
					#endif
			case .text(let format, _, _, _):
				switch format {
				case .date:
					ElicitationDateField(
						title: title,
						required: field.required,
						includesTime: false,
						rawValue: textBinding(for: field.key)
					)
				case .dateTime:
					ElicitationDateField(
						title: title,
						required: field.required,
						includesTime: true,
						rawValue: textBinding(for: field.key)
					)
				case .email:
					Text(title)
						.font(.subheadline.weight(.medium))
					TextField(field.label, text: textBinding(for: field.key))
						#if os(iOS)
							.keyboardType(.emailAddress)
							.textInputAutocapitalization(.never)
						#endif
						.autocorrectionDisabled()
				case .uri:
					Text(title)
						.font(.subheadline.weight(.medium))
					TextField("https://example.com", text: textBinding(for: field.key))
						#if os(iOS)
							.keyboardType(.URL)
							.textInputAutocapitalization(.never)
						#endif
						.autocorrectionDisabled()
				case nil:
					Text(title)
						.font(.subheadline.weight(.medium))
					TextField(field.label, text: textBinding(for: field.key))
				}
			}

			if let description = field.description, !description.isEmpty {
				Text(description)
					.font(.caption)
					.foregroundStyle(.secondary)
			}
		}
		.padding(.vertical, 2)
	}

	private func textBinding(for key: String) -> Binding<String> {
		Binding(
			get: {
				if case .text(let value) = draft[key] { return value }
				return ""
			},
			set: { newValue in
				draft[key] = .text(newValue)
				validationMessage = nil
			}
		)
	}

	private func boolBinding(for key: String) -> Binding<Bool> {
		Binding(
			get: {
				if case .bool(let flag) = draft[key] { return flag }
				return false
			},
			set: { newValue in
				draft[key] = .bool(newValue)
				validationMessage = nil
			}
		)
	}

	private func multiselectBinding(for key: String, option: String) -> Binding<Bool> {
		Binding(
			get: {
				if case .selected(let list) = draft[key] { return list.contains(option) }
				return false
			},
			set: { selected in
				var current: [String] = if case .selected(let list) = draft[key] { list } else { [] }
				if selected {
					if !current.contains(option) { current.append(option) }
				} else {
					current.removeAll { $0 == option }
				}
				draft[key] = .selected(current)
				validationMessage = nil
			}
		)
	}
}

private struct ElicitationDateField: View {
	let title: String
	let required: Bool
	let includesTime: Bool
	@Binding var rawValue: String

	private var isSet: Bool { !rawValue.isEmpty }

	private var dateBinding: Binding<Date> {
		Binding(
			get: { Self.parse(rawValue, includesTime: includesTime) ?? .now },
			set: { rawValue = Self.format($0, includesTime: includesTime) }
		)
	}

	var body: some View {
		if required {
			DatePicker(
				title,
				selection: dateBinding,
				displayedComponents: includesTime ? [.date, .hourAndMinute] : [.date]
			)
			.onAppear {
				if rawValue.isEmpty {
					rawValue = Self.format(.now, includesTime: includesTime)
				}
			}
		} else {
			Toggle(
				title,
				isOn: Binding(
					get: { isSet },
					set: { enabled in
						rawValue = enabled ? Self.format(.now, includesTime: includesTime) : ""
					}
				)
			)
			if isSet {
				DatePicker(
					title,
					selection: dateBinding,
					displayedComponents: includesTime ? [.date, .hourAndMinute] : [.date]
				)
				.labelsHidden()
			}
		}
	}

	private static func format(_ date: Date, includesTime: Bool) -> String {
		if includesTime {
			let formatter = ISO8601DateFormatter()
			formatter.formatOptions = [.withInternetDateTime]
			formatter.timeZone = TimeZone(secondsFromGMT: 0)
			return formatter.string(from: date)
		}
		let formatter = ISO8601DateFormatter()
		formatter.formatOptions = [.withFullDate]
		formatter.timeZone = TimeZone.current
		return formatter.string(from: date)
	}

	private static func parse(_ raw: String, includesTime: Bool) -> Date? {
		guard !raw.isEmpty else { return nil }
		let formatter = ISO8601DateFormatter()
		if includesTime {
			formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
			if let d = formatter.date(from: raw) { return d }
			formatter.formatOptions = [.withInternetDateTime]
			return formatter.date(from: raw)
		}
		formatter.formatOptions = [.withFullDate]
		formatter.timeZone = TimeZone.current
		return formatter.date(from: raw)
	}
}
