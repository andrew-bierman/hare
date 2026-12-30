import HareKit
import HareUI
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

private struct PreparedAttachment: Sendable {
	let filename: String
	let mediaType: String?
	let data: Data
}

struct ChatComposer: View {
	@Bindable var session: ChatSession
	let aiConsentAcknowledged: Bool
	@Environment(AppModel.self) private var model
	@Environment(\.skillAutocompleteAgentID) private var agentID: Agent.ID?
	@ScaledMetric(relativeTo: .title2) private var composerButtonSize: CGFloat = 32
	@FocusState private var isFocused: Bool
	@State private var showsPhotoPicker = false
	@State private var showsFileImporter = false
	@State private var selectedPhotos: [PhotosPickerItem] = []
	@State private var attachmentError: String?
	@State private var isImportingAttachments = false
	@State private var isDropTargeted = false
	@State private var sendTrigger = 0
	@State private var stopTrigger = 0
	@State private var skills: [AgentSkill] = []
	@State private var isLoadingSkills = false
	@State private var caretUTF16Offset = 0
	@State private var slashMatch: SkillSlashMatch?
	@State private var slashMatches: [AgentSkill] = []
	@State private var slashIndex = 0
	@State private var dismissedSlashInput: String?

	private var canSend: Bool {
		aiConsentAcknowledged && session.canSendDraft
	}

	private var remainingAttachmentSlots: Int {
		max(0, AttachmentLimits.maxPerMessage - session.pendingAttachments.count)
	}

	private var canAttachMore: Bool {
		aiConsentAcknowledged && !session.isUploadingAttachments && !isImportingAttachments && remainingAttachmentSlots > 0
	}

	private var activeSlashIndex: Int {
		slashMatches.isEmpty ? 0 : min(slashIndex, slashMatches.count - 1)
	}

	private var activeSlashSkill: AgentSkill? {
		guard slashMatches.indices.contains(activeSlashIndex) else { return nil }
		return slashMatches[activeSlashIndex]
	}

	var body: some View {
		VStack(alignment: .leading, spacing: HareSpacing.xs) {
			if !slashMatches.isEmpty {
				SkillAutocompleteMenu(
					skills: slashMatches,
					activeIndex: activeSlashIndex,
					onSelect: { applySlashSkill($0.slug) }
				)
				.accessibilityIdentifier("skillSlashMenu")
			}
			if !session.pendingAttachments.isEmpty {
				PendingAttachmentStrip(
					attachments: session.pendingAttachments,
					disabled: session.isUploadingAttachments,
					onRemove: { session.removePendingAttachment(id: $0) }
				)
				.equatable()
			}

			HStack(alignment: .bottom, spacing: HareSpacing.sm) {
				Menu {
					Button("Photo Library", systemImage: "photo.on.rectangle") {
						showsPhotoPicker = true
					}
					Button("Choose Files", systemImage: "doc") {
						showsFileImporter = true
					}
				} label: {
					if isImportingAttachments {
						ProgressView()
							.controlSize(.small)
							.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
					} else {
						Image(systemName: "plus.circle.fill")
							.font(HareTypography.title2)
							.foregroundStyle(canAttachMore ? Color.secondary : Color.secondary.opacity(0.35))
							.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
					}
				}
				.menuStyle(.borderlessButton)
				.fixedSize()
				.disabled(!canAttachMore)
				.accessibilityLabel("Attach")
				.accessibilityHint("Attach photos or files")
				.help("Attach photos or files")

				TextField("Message", text: $session.draft, axis: .vertical)
					.lineLimit(1...8)
					.textFieldStyle(.plain)
					.focused($isFocused)
					.padding(.vertical, HareSpacing.xs)
					.padding(.leading, HareSpacing.xxs)
					.onSubmit(submit)
					.onKeyPress(keys: [.return], phases: .down) { press in
						if press.modifiers.contains(.shift) {
							return .ignored
						}
						if acceptSlashSkillOnReturn() {
							return .handled
						}
						guard canSend else { return .handled }
						send()
						return .handled
					}
					.onKeyPress(keys: [.downArrow], phases: .down) { _ in
						guard !slashMatches.isEmpty else { return .ignored }
						slashIndex = (activeSlashIndex + 1) % slashMatches.count
						return .handled
					}
					.onKeyPress(keys: [.upArrow], phases: .down) { _ in
						guard !slashMatches.isEmpty else { return .ignored }
						slashIndex = (activeSlashIndex - 1 + slashMatches.count) % slashMatches.count
						return .handled
					}
					.onKeyPress(keys: [.tab], phases: .down) { _ in
						guard let chosen = activeSlashSkill else { return .ignored }
						applySlashSkill(chosen.slug)
						return .handled
					}
					.onKeyPress(keys: [.escape], phases: .down) { _ in
						guard !slashMatches.isEmpty else { return .ignored }
						dismissSlashMenu()
						return .handled
					}
					.onChange(of: session.draft) { previous, current in
						dismissedSlashInput = nil
						let hadMatch = slashMatch != nil
						updateCaret(from: previous, to: current)
						refreshMatches(resetIndex: true)
						if slashMatch != nil, !hadMatch {
							Task { await loadSkills() }
						}
					}

				HareGlassContainer(spacing: HareSpacing.xs) {
					HStack(spacing: HareSpacing.xs) {
						if session.isBusy {
							Button {
								stopTrigger += 1
								Task { await session.stop() }
							} label: {
								Image(systemName: "stop.circle.fill")
									.font(HareTypography.title2)
									.foregroundStyle(.red)
									.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
							}
							.buttonStyle(canSend ? AnyButtonStyle(.plain) : AnyButtonStyle(.borderedProminent))
							.keyboardShortcut(.escape, modifiers: [])
							.disabled(session.status != .connected)
							.accessibilityLabel("Stop")
							.accessibilityHint("Stops the active reply")
							.help("Stop generating")

							if canSend {
								Button(action: steer) {
									Image(systemName: "arrow.turn.down.right.circle.fill")
										.font(HareTypography.title2)
										.foregroundStyle(HareColors.accent)
										.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
								}
								.buttonStyle(.plain)
								.accessibilityLabel("Steer")
								.accessibilityHint("Stops the active reply and sends this message immediately")
								.help("Steer active reply with this message")
							}
						}

						// Sending while a reply runs queues the message. With an empty draft Stop
						// above is the only primary button, so Send stays hidden until there is one.
						if !session.isBusy || canSend {
							Button(action: send) {
							if session.isUploadingAttachments {
								ProgressView()
									.controlSize(.small)
									.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
							} else {
								Image(systemName: "arrow.up.circle.fill")
									.font(HareTypography.title2)
									.foregroundStyle(canSend ? HareColors.accent : Color.secondary.opacity(0.4))
									.frame(minWidth: composerButtonSize, minHeight: composerButtonSize)
							}
						}
						.buttonStyle(.plain)
						.keyboardShortcut(.return, modifiers: .command)
						.disabled(!canSend)
						.accessibilityLabel(
							session.isUploadingAttachments
								? "Uploading"
								: (session.isBusy ? "Queue message" : "Send")
						)
							.accessibilityHint(session.isBusy ? "Queues message behind the active reply" : "Sends message")
							.help(session.isBusy ? "Queue message" : "Send message")
						}
					}
				}
			}
		}
		.padding(.horizontal, HareSpacing.md)
		.padding(.vertical, HareSpacing.xs)
		.hareGlassSurface(cornerRadius: HareRadius.xl, interactive: true)
		.overlay(
			RoundedRectangle(cornerRadius: HareRadius.xl, style: .continuous)
				.strokeBorder(
					isDropTargeted
						? HareColors.accent
						: (isFocused ? HareColors.accent.opacity(0.5) : HareColors.separator.opacity(0.5)),
					lineWidth: isDropTargeted ? 2 : 1
				)
		)
		.hareSensoryFeedback(.impact, trigger: sendTrigger)
		.hareSensoryFeedback(.warning, trigger: stopTrigger)
		.padding(.horizontal)
		.padding(.vertical, 10)
		.photosPicker(
			isPresented: $showsPhotoPicker,
			selection: $selectedPhotos,
			maxSelectionCount: max(1, remainingAttachmentSlots),
			matching: .images
		)
		.onChange(of: selectedPhotos) { _, items in
			guard !items.isEmpty else { return }
			selectedPhotos = []
			Task { await importPhotos(items) }
		}
		.fileImporter(
			isPresented: $showsFileImporter,
			allowedContentTypes: AttachmentPlatformHelper.supportedContentTypes(),
			allowsMultipleSelection: true
		) { result in
			switch result {
			case .success(let urls):
				importFiles(urls)
			case .failure(let error):
				attachmentError = error.localizedDescription
			}
		}
		.dropDestination(for: URL.self) { urls, _ in
			guard canAttachMore, !urls.isEmpty else { return false }
			importFiles(urls)
			return true
		} isTargeted: { targeted in
			isDropTargeted = targeted
		}
		.alert("Could Not Attach File", isPresented: Binding(
			get: { attachmentError != nil },
			set: { if !$0 { attachmentError = nil } }
		)) {
			Button("OK", role: .cancel) { attachmentError = nil }
		} message: {
			Text(attachmentError ?? "")
		}
		.task(id: agentID) {
			caretUTF16Offset = session.draft.utf16.count
			await loadSkills()
		}
		.onChange(of: session.isBusy) { wasBusy, isBusy in
			if wasBusy, !isBusy {
				Task { await loadSkills() }
			}
		}
	}

	private func submit() {
		if acceptSlashSkillOnReturn() { return }
		send()
	}

	private func send() {
		guard canSend else { return }
		sendTrigger += 1
		Task { await session.send() }
	}

	private func steer() {
		guard canSend else { return }
		sendTrigger += 1
		Task { await session.steer() }
	}

	private func acceptSlashSkillOnReturn() -> Bool {
		guard let chosen = activeSlashSkill else { return false }
		if session.draft.lowercased() == "/\(chosen.slug)" { return false }
		applySlashSkill(chosen.slug)
		return true
	}

	private func applySlashSkill(_ slug: String) {
		guard let match = slashMatch else { return }
		let replacement = "/\(slug) "
		let updated = replacingUTF16Range(in: session.draft, range: match.range, with: replacement)
		let caret = min(match.range.lowerBound + replacement.utf16.count, updated.utf16.count)
		session.draft = updated
		caretUTF16Offset = caret
		dismissedSlashInput = nil
		slashIndex = 0
		slashMatch = nil
		slashMatches = []
		isFocused = true
	}

	private func dismissSlashMenu() {
		dismissedSlashInput = session.draft
		slashMatch = nil
		slashMatches = []
	}

	private func refreshMatches(resetIndex: Bool = false) {
		guard dismissedSlashInput != session.draft else {
			slashMatch = nil
			slashMatches = []
			return
		}
		guard let match = SkillSlashAutocomplete.match(in: session.draft, caretUTF16Offset: caretUTF16Offset) else {
			slashMatch = nil
			slashMatches = []
			slashIndex = 0
			return
		}
		let query = match.query
		let matches = skills.filter { skill in
			query.isEmpty
				|| skill.slug.lowercased().contains(query)
				|| skill.title.lowercased().contains(query)
				|| skill.description.lowercased().contains(query)
		}
		slashMatch = match
		slashMatches = matches
		if resetIndex || slashIndex >= matches.count {
			slashIndex = 0
		}
	}

	private func updateCaret(from previous: String, to current: String) {
		guard !current.isEmpty else {
			caretUTF16Offset = 0
			return
		}
		let oldUTF16 = previous.utf16
		let newUTF16 = current.utf16
		let oldCount = oldUTF16.count
		let newCount = newUTF16.count

		var oldStart = oldUTF16.startIndex
		var newStart = newUTF16.startIndex
		var prefix = 0
		while oldStart < oldUTF16.endIndex, newStart < newUTF16.endIndex, oldUTF16[oldStart] == newUTF16[newStart] {
			oldUTF16.formIndex(after: &oldStart)
			newUTF16.formIndex(after: &newStart)
			prefix += 1
		}

		var oldEnd = oldUTF16.endIndex
		var newEnd = newUTF16.endIndex
		var suffix = 0
		let maxSuffix = min(oldCount - prefix, newCount - prefix)
		while suffix < maxSuffix {
			oldUTF16.formIndex(before: &oldEnd)
			newUTF16.formIndex(before: &newEnd)
			if oldUTF16[oldEnd] != newUTF16[newEnd] { break }
			suffix += 1
		}
		caretUTF16Offset = prefix + (newCount - prefix - suffix)
	}

	private func replacingUTF16Range(in text: String, range: Range<Int>, with replacement: String) -> String {
		let length = text.utf16.count
		let lowerOffset = min(max(range.lowerBound, 0), length)
		let upperOffset = min(max(range.upperBound, lowerOffset), length)
		let lower = String.Index(utf16Offset: lowerOffset, in: text)
		let upper = String.Index(utf16Offset: upperOffset, in: text)
		return text.replacingCharacters(in: lower..<upper, with: replacement)
	}

	@MainActor
	private func loadSkills() async {
		guard !isLoadingSkills, let orgID = model.selectedOrgID, let agentID else { return }
		isLoadingSkills = true
		defer { isLoadingSkills = false }
		do {
			let loaded = try await model.client.listAgentSkills(orgId: orgID, agentId: agentID)
			skills = loaded.filter { $0.status == .active }
		} catch {
			// Skill suggestions are optional; keep the previous list when the fetch fails.
		}
		refreshMatches()
	}

	private func importPhotos(_ items: [PhotosPickerItem]) async {
		isImportingAttachments = true
		defer { isImportingAttachments = false }
		for item in items {
			do {
				guard let data = try await item.loadTransferable(type: Data.self) else { continue }
				let contentType = item.supportedContentTypes.first
				let ext = contentType?.preferredFilenameExtension ?? "jpg"
				let suggestedName = "photo.\(ext)"
				let normalized = await Task.detached(priority: .userInitiated) {
					AttachmentPlatformHelper.normalizePickedImage(
						data: data, suggestedFilename: suggestedName, contentType: contentType)
				}.value
				guard let normalized else {
					throw AttachmentError.unsupportedType(suggestedName)
				}
				try session.addPendingAttachment(
					filename: normalized.filename, mediaType: normalized.mediaType, data: normalized.data)
			} catch {
				attachmentError = error.localizedDescription
				break
			}
		}
	}

	private func importFiles(_ urls: [URL]) {
		Task { await loadFiles(urls) }
	}

	private func loadFiles(_ urls: [URL]) async {
		guard !urls.isEmpty else { return }
		isImportingAttachments = true
		defer { isImportingAttachments = false }
		let result: Result<[PreparedAttachment], any Error> = await Task.detached(priority: .userInitiated) {
			var prepared: [PreparedAttachment] = []
			prepared.reserveCapacity(urls.count)
			for url in urls {
				let accessed = url.startAccessingSecurityScopedResource()
				defer { if accessed { url.stopAccessingSecurityScopedResource() } }
				do {
					let values = try url.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .nameKey])
					let filename = values.name ?? url.lastPathComponent
					if let size = values.fileSize, size > AttachmentLimits.maxBytes {
						return .failure(AttachmentError.tooLarge(filename: filename, maxBytes: AttachmentLimits.maxBytes))
					}
					let data = try Data(contentsOf: url)
					if let contentType = values.contentType, contentType.conforms(to: .image),
						let normalized = AttachmentPlatformHelper.normalizePickedImage(
							data: data, suggestedFilename: filename, contentType: contentType)
					{
						prepared.append(PreparedAttachment(
							filename: normalized.filename,
							mediaType: normalized.mediaType,
							data: normalized.data
						))
					} else {
						let declared = values.contentType?.preferredMIMEType
						prepared.append(PreparedAttachment(filename: filename, mediaType: declared, data: data))
					}
				} catch {
					return .failure(error)
				}
			}
			return .success(prepared)
		}.value

		switch result {
		case .success(let prepared):
			for item in prepared {
				do {
					try session.addPendingAttachment(
						filename: item.filename, mediaType: item.mediaType, data: item.data)
				} catch {
					attachmentError = error.localizedDescription
					break
				}
			}
		case .failure(let error):
			attachmentError = error.localizedDescription
		}
	}
}

