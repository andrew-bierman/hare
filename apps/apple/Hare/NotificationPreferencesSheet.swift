import HareKit
import HareUI
import SwiftUI

/// Per-account APNs notification preferences and registered devices.
/// Tokens are never shown in full and are only removed through the signed-in user's routes.
struct NotificationPreferencesSheet: View {
	@Environment(AppModel.self) private var app
	@Environment(\.dismiss) private var dismiss

	@State private var preferences = NotificationPreferences.defaults
	@State private var devices: [PushDevice] = []
	@State private var isLoading = false
	@State private var isSaving = false
	@State private var hasLoaded = false
	@State private var loadError: String?
	@State private var actionError: String?
	@State private var deviceToRemove: PushDevice?
	@State private var hasChanges = false

	var body: some View {
		NavigationStack {
			List {
				if let loadError {
					Section {
						HareInlineErrorView(loadError) {
							Task { await load() }
						}
					}
				}

				Section {
					Toggle(
						"Run Completed",
						isOn: Binding(
							get: { preferences.runCompleted },
							set: { preferences = preferences.setting(runCompleted: $0); hasChanges = true }
						))
					Toggle(
						"Approval Required",
						isOn: Binding(
							get: { preferences.approvalRequired },
							set: { preferences = preferences.setting(approvalRequired: $0); hasChanges = true }
						))
					Toggle(
						"Scheduled Task Failed",
						isOn: Binding(
							get: { preferences.scheduledTaskFailed },
							set: { preferences = preferences.setting(scheduledTaskFailed: $0); hasChanges = true }
						))
					Toggle(
						"Quiet Hours",
						isOn: Binding(
							get: { preferences.quietHoursEnabled },
							set: { preferences = preferences.setting(quietHoursEnabled: $0); hasChanges = true }
						))
				} header: {
					Text("Preferences")
				} footer: {
					Text("Choose which APNs notifications this account receives on its registered devices.")
				}
				.disabled(isSaving || (isLoading && !hasLoaded))

				Section {
					if devices.isEmpty {
						Label("No devices registered", systemImage: "bell.slash")
							.foregroundStyle(.secondary)
					} else {
						ForEach(devices) { device in
							Label {
								VStack(alignment: .leading, spacing: HareSpacing.xxs) {
									Text(device.platform.displayName)
										.font(HareTypography.body)
									Text(device.shortToken)
										.font(HareTypography.caption.monospaced())
										.foregroundStyle(.secondary)
								}
							} icon: {
								Image(systemName: device.platform.systemImage)
							}
							.swipeActions(edge: .trailing, allowsFullSwipe: false) {
								Button("Remove", systemImage: "trash", role: .destructive) {
									deviceToRemove = device
								}
								.accessibilityHint("Removes \(device.platform.displayName) from push notifications")
							}
							.contextMenu {
								Button("Remove Device", systemImage: "trash", role: .destructive) {
									deviceToRemove = device
								}
							}
						}
					}
				} header: {
					Text("Devices")
				} footer: {
					Text("Devices registered to this account for push notifications.")
				}
			}
			.overlay {
				if isLoading && !hasLoaded {
					ProgressView("Loading Notifications…")
				}
			}
			.refreshable { await load() }
			.navigationTitle("Notifications")
			#if os(iOS)
				.navigationBarTitleDisplayMode(.inline)
			#endif
			.toolbar {
				ToolbarItem(placement: .cancellationAction) {
					Button("Done", systemImage: "xmark") { dismiss() }
						.labelStyle(.iconOnly)
						.accessibilityLabel("Done")
				}
				ToolbarItem(placement: .confirmationAction) {
					Button("Save") {
						Task { await save() }
					}
					.disabled(!hasChanges || isSaving || isLoading)
					.accessibilityHint("Saves notification preference changes")
				}
			}
			.confirmationDialog(
				"Remove Device?",
				isPresented: Binding(
					get: { deviceToRemove != nil },
					set: { if !$0 { deviceToRemove = nil } }
				),
				titleVisibility: .visible,
				presenting: deviceToRemove
			) { device in
				Button("Remove Device", systemImage: "trash", role: .destructive) {
					Task { await remove(device) }
				}
				Button("Cancel", systemImage: "xmark", role: .cancel) {}
			} message: { device in
				Text("\(device.platform.displayName) stops receiving notifications until it is registered again.")
			}
			.alert(
				"Couldn't Update Notifications",
				isPresented: Binding(
					get: { actionError != nil },
					set: { if !$0 { actionError = nil } }
				)
			) {
				Button("OK", systemImage: "checkmark", role: .cancel) {}
			} message: {
				Text(actionError ?? "")
			}
			.task { await load() }
		}
		.duoDisablesVerticalToolbar()
		#if os(macOS)
			.frame(minWidth: 460, minHeight: 420)
		#endif
	}

	@MainActor
	private func load() async {
		guard !isLoading else { return }
		isLoading = true
		loadError = nil
		defer { isLoading = false }
		async let loadedPreferences = app.client.notificationPreferences()
		async let loadedDevices = app.client.pushDevices()
		do {
			let (newPreferences, newDevices) = try await (loadedPreferences, loadedDevices)
			preferences = newPreferences
			devices = newDevices
			hasChanges = false
			hasLoaded = true
		} catch {
			if !hasLoaded { loadError = error.localizedDescription }
		}
	}

	@MainActor
	private func save() async {
		guard !isSaving else { return }
		isSaving = true
		actionError = nil
		defer { isSaving = false }
		do {
			preferences = try await app.client.updateNotificationPreferences(preferences)
			hasChanges = false
		} catch {
			actionError = error.localizedDescription
		}
	}

	@MainActor
	private func remove(_ device: PushDevice) async {
		actionError = nil
		do {
			_ = try await app.client.unregisterPushDevice(token: device.token)
			devices.removeAll { $0.id == device.id }
		} catch {
			actionError = error.localizedDescription
		}
	}
}
