#if ENABLE_CARPLAY && canImport(CarPlay)
	import CarPlay
	import HareKit
	import Observation

	/// The car's screen: the selected org's agents, each a voice call away. Named in Info-CarPlay.plist.
	@available(iOS 26.4, *)
	final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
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
			let call = CarPlayCall(interface: interfaceController, model: model)
			self.call = call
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
			let title = model.selectedOrg?.name ?? "Hare"
			let emptyText =
				if isLoading { "Loading agents…" }
				else if !model.isSignedIn { "Sign in on iPhone" }
				else if model.errorMessage != nil { "Couldn’t load agents" }
				else { "No agents" }
			let visibleAgents = Array(model.agents.prefix(CPListTemplate.maximumItemCount))
			let signature = CarPlayListRenderSignature(
				title: title,
				emptyText: emptyText,
				isLoading: isLoading,
				rows: visibleAgents.map {
					CarPlayAgentRowSignature(id: $0.id, name: $0.name, isSuspended: $0.status == .suspended)
				}
			)
			guard signature != lastRenderSignature else { return }
			lastRenderSignature = signature

			list.title = title
			list.emptyViewTitleVariants = [emptyText]
			list.showsSpinnerWhileEmpty = isLoading
			let items = visibleAgents.map { item(for: $0) }
			list.updateSections(items.isEmpty ? [] : [CPListSection(items: items)])
		}

		private func item(for agent: Agent) -> CPListItem {
			let isSuspended = agent.status == .suspended
			let item = CPListItem(text: agent.name, detailText: isSuspended ? "Paused" : nil)
			item.isEnabled = !isSuspended
			item.handler = { [weak self] _, completion in
				// Completed at once: the call's own template shows the progress from here.
				completion()
				guard let call = self?.call else { return }
				Task { await call.start(agent) }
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
		let rows: [CarPlayAgentRowSignature]
	}
#endif
