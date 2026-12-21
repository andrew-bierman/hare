import HareKit
import SwiftUI

/// An agent's settings, rendered from the json-render spec hare-web serves (J1) with stock SwiftUI controls,
/// so the layout changes server-side. Owners and admins save a new version; members see it read-only but can
/// still edit their own memory.
struct AgentSettingsView: View {
	let agent: Agent
	/// The open chat, for the member's memory callables.
	let session: ChatSession?
	/// Closes the inspector; a sheet dismisses itself.
	var close: (() -> Void)?
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss
	@State private var model: SpecSettingsModel?
	@State private var noOrg = false
	@State private var showsMemory = false

	var body: some View {
		NavigationStack {
			Group {
				if let model, let render = model.renderModel {
					SettingsSpecForm(model: render)
						.disabled(model.isSaving)
				} else if let error = model?.loadError ?? (noOrg ? "No organization is selected." : nil) {
					ContentUnavailableView {
						Label("Couldn't Load Settings", systemImage: "exclamationmark.triangle")
					} description: {
						Text(error)
					} actions: {
						Button("Try Again") { Task { await model?.load() } }
					}
				} else {
					ProgressView()
				}
			}
			.navigationTitle("\(agent.name) Settings")
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done") { if let close { close() } else { dismiss() } }
				}
				if let model, model.canEdit {
					ToolbarItem(placement: .confirmationAction) {
						Button("Save") { Task { await model.save() } }
							.disabled(!model.canSave)
							.keyboardShortcut("s")
					}
				}
				ToolbarItem(placement: .secondaryAction) {
					Button("Your Memory", systemImage: "brain") { showsMemory = true }
				}
				if let model, model.canEdit {
					ToolbarItem(placement: .secondaryAction) {
						Button("Discard Changes", systemImage: "arrow.uturn.backward", role: .destructive) { model.discard() }
							.disabled(!model.isDirty || model.isSaving)
					}
				}
			}
			.safeAreaInset(edge: .bottom) {
				if let model, let error = model.saveError {
					Label(error, systemImage: "exclamationmark.triangle")
						.foregroundStyle(.red)
						.padding()
						.frame(maxWidth: .infinity)
						.background(.bar)
				}
			}
			.sheet(isPresented: $showsMemory) {
				NavigationStack {
					Form {
						MemoryEditor(
							session: session,
							enabled: model?.draft.value(at: ["memory", "enabled"])?.bool ?? true)
					}
					.formStyle(.grouped)
					.navigationTitle("Your Memory")
					.toolbar {
						ToolbarItem(placement: .cancellationAction) {
							Button("Done") { showsMemory = false }
						}
					}
				}
			}
		}
		.task(id: agent.id) {
			let model = app.agentSettings(for: agent)
			self.model = model
			noOrg = model == nil
			await model?.load()
		}
	}
}

/// The member's own memory with this agent, through the agent's `getMemory`/`setMemory` callables.
private struct MemoryEditor: View {
	let session: ChatSession?
	let enabled: Bool
	@State private var text: String?
	@State private var draft = ""
	@State private var error: String?
	@State private var isSaving = false

	var body: some View {
		Section {
			if !enabled {
				Text("Memory is off for this agent.").foregroundStyle(.secondary)
			} else if let text {
				TextField("Memory", text: $draft, prompt: Text("Nothing yet."), axis: .vertical)
					.lineLimit(6...20)
				Button("Save Memory") {
					Task {
						isSaving = true
						defer { isSaving = false }
						do {
							let saved = try await session?.call("setMemory", [.string(draft)])
							self.text = saved?.string ?? draft
							error = nil
						} catch {
							self.error = error.localizedDescription
						}
					}
				}
				.disabled(draft == text || isSaving)
			} else if error == nil {
				ProgressView()
			}
			if let error {
				Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red)
			}
		} header: {
			Text("Memory")
		} footer: {
			Text("What this agent keeps about you across conversations. Only you see it. Edits reach the agent with your next message.")
		}
		.task(id: enabled) {
			guard enabled, text == nil else { return }
			do {
				guard let session else { throw ChatError.notConnected }
				let memory = try await session.call("getMemory").string ?? ""
				text = memory
				draft = memory
			} catch {
				self.error = error.localizedDescription
			}
		}
	}
}

extension Array {
	fileprivate subscript(safe index: Int) -> Element? {
		indices.contains(index) ? self[index] : nil
	}
}
