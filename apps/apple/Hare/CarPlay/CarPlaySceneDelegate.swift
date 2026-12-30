#if ENABLE_CARPLAY && canImport(CarPlay)
	import CarPlay
	import HareKit
	import Observation

	/// The car's screen: the agents called last, then all of the selected org's, each a voice call away. Opening
	/// Hare in the car calls the last agent again, so voice comes first. Named in Info-CarPlay.plist.
	@available(iOS 26.4, *)
	final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
		/// The scene on the car's screen, for a call asked of Siri while Hare is open there.
		private(set) static weak var connected: CarPlaySceneDelegate?
		/// Shared with the phone's window: a second API client would race it on refresh-token rotation.
		private let model = HareApp.model
		private let list = CPListTemplate(title: "Hare", sections: [])
		private var call: CarPlayCall?
		private var tasks: [Task<Void, Never>] = []
		private var isLoading = false
		private var lastRenderSignature: CarPlayListRenderSignature?

		func templateApplicationScene(
			_ templateApplicationScene: CPTemplateApplicationScene,
			didConnect interfaceController: CPInterfaceController
		) {
			let call = CarPlayCall(interface: interfaceController, model: model) { [weak self] in self?.render() }
			self.call = call
			Self.connected = self
			interfaceController.delegate = call
			isLoading = true
			render()
			// CarPlay needs a root before this returns, so the list starts out loading.
			interfaceController.setRootTemplate(list, animated: false) { _, _ in }
			tasks = [Task { await load() }, Task { await follow() }]
		}

		func templateApplicationScene(
			_ templateApplicationScene: CPTemplateApplicationScene,
			didDisconnectInterfaceController interfaceController: CPInterfaceController
		) {
			tasks.forEach { $0.cancel() }
			tasks = []
			call?.hangUp()
			call = nil
			lastRenderSignature = nil
			if Self.connected === self { Self.connected = nil }
		}

		/// Calls `agent` on the car's screen.
		func startCall(with agent: Agent) {
			guard let call else { return }
			Task { await call.start(agent) }
		}

		/// The car can launch the app without its phone window, so the sign-in may not be restored yet.
		private func load() async {
			if model.isSignedIn {
				await model.refresh()
			} else {
				await model.restore()
			}
			guard !Task.isCancelled else { return }
			isLoading = false
			render()
			// Voice first: back to the agent called last, unless the driver has already picked one. Someone who
			// has never placed a call gets the list instead of an open microphone.
			if let last = menu.recent.first, call?.isBusy == false { await call?.start(last) }
		}

		private var menu: HandsFreeCall.Menu {
			model.handsFreeMenu(limit: CPListTemplate.maximumItemCount)
		}

		private func follow() async {
			while !Task.isCancelled {
				let (stream, continuation) = AsyncStream<Void>.makeStream()
				withObservationTracking {
					// Everything `render` reads from the model.
					_ = (model.isSignedIn, model.agents, model.errorMessage, model.selectedOrg?.name)
				} onChange: {
					continuation.finish()
				}
				for await _ in stream {}
				guard !Task.isCancelled else { break }
				render()
			}
		}

		private func render() {
			// A list template's title is fixed once made, so the organization names the section of its agents.
			let title = model.selectedOrg?.name ?? "All Agents"
			let emptyText =
				if isLoading { "Loading agents…" }
				else if !model.isSignedIn { "Not signed in" }
				else if model.errorMessage != nil { "Couldn’t load agents" }
				else { "No agents" }
			let menu = menu
			let signature = CarPlayListRenderSignature(
				title: title,
				emptyText: emptyText,
				isLoading: isLoading,
				recent: menu.recent.map(\.id),
				rows: menu.all.map {
					CarPlayAgentRowSignature(id: $0.id, name: $0.name, isSuspended: !$0.isCallable)
				}
			)
			guard signature != lastRenderSignature else { return }
			lastRenderSignature = signature

			list.emptyViewTitleVariants = [emptyText]
			list.showsSpinnerWhileEmpty = isLoading
			var sections: [CPListSection] = []
			if !menu.recent.isEmpty {
				sections.append(
					CPListSection(items: menu.recent.map { item(for: $0) }, header: "Recent", sectionIndexTitle: nil))
			}
			if !menu.all.isEmpty {
				sections.append(
					CPListSection(
						items: menu.all.map { item(for: $0) }, header: title,
						sectionIndexTitle: nil))
			}
			list.updateSections(sections)
		}

		private func item(for agent: Agent) -> CPListItem {
			let isSuspended = !agent.isCallable
			let item = CPListItem(text: agent.name, detailText: isSuspended ? "Paused" : nil)
			item.isEnabled = !isSuspended
			item.handler = { [weak self] _, completion in
				// Completed at once: the call's own template shows the progress from here.
				completion()
				self?.startCall(with: agent)
			}
			return item
		}
	}

	private struct CarPlayAgentRowSignature: Equatable, Sendable {
		let id: Agent.ID
		let name: String
		let isSuspended: Bool
	}

	private struct CarPlayListRenderSignature: Equatable, Sendable {
		let title: String
		let emptyText: String
		let isLoading: Bool
		let recent: [Agent.ID]
		let rows: [CarPlayAgentRowSignature]
	}
#endif
