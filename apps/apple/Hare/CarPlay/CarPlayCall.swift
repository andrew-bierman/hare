#if ENABLE_CARPLAY && canImport(CarPlay)
	import CarPlay
	import HareKit
	import Observation

	/// Voice calls from the car, one at a time, each shown in a modal voice control template.
	@available(iOS 26.4, *)
	@MainActor
	final class CarPlayCall: NSObject, CPInterfaceControllerDelegate {
		private let interface: CPInterfaceController
		private let model: AppModel
		/// The call on screen; both are nil once it is over or hung up.
		private var voice: VoiceSession?
		private var template: CPVoiceControlTemplate?
		/// Runs when a call was placed, so the list can move its agent to the top.
		private let onCallPlaced: @MainActor () -> Void

		init(interface: CPInterfaceController, model: AppModel, onCallPlaced: @escaping @MainActor () -> Void = {}) {
			self.interface = interface
			self.model = model
			self.onCallPlaced = onCallPlaced
		}

		/// Whether a call or one of its alerts is on screen.
		var isBusy: Bool { voice != nil || interface.presentedTemplate != nil }

		func start(_ agent: Agent) async {
			guard !isBusy else { return }
			// The disclosure is too long to agree to while driving, so the car only says it is missing. Apple's
			// CarPlay guidelines forbid telling a driver to pick up the phone.
			let hasConsent = UserDefaults.standard.bool(forKey: AIDataSharingConsent.acknowledgedKey)
			if let blocker = model.handsFreeBlocker(hasConsent: hasConsent) {
				await alert(blocker.titles)
				return
			}
			guard let voice = model.voiceSession(for: agent, allowBargeIn: HandsFreeCall.allowBargeIn) else { return }
			onCallPlaced()
			let template = CPVoiceControlTemplate(
				voiceControlStates: HandsFreeCall.State.allCases.map { controlState($0, agentName: agent.name) })
			self.voice = voice
			self.template = template
			do {
				_ = try await interface.presentTemplate(template, animated: true)
			} catch {
				if self.voice === voice { hangUp() }
				return
			}
			// The car may have disconnected meanwhile.
			guard self.voice === voice else { return }

			let updates = Task { await follow(voice, in: template) }
			await voice.call()
			updates.cancel()
			// Hung up from here: the template is already going away, and there is nothing to explain.
			guard self.voice === voice else { return }
			self.voice = nil
			self.template = nil
			await dismiss(template)
			if let error = voice.errorText { await alert([error, "The call ended."]) }
		}

		/// Ends the call without touching the screen.
		func hangUp() {
			voice?.hangUp()
			voice = nil
			template = nil
		}

		func templateDidDisappear(_ aTemplate: CPTemplate, animated: Bool) {
			guard let template, aTemplate === template else { return }
			// Still presented means only covered, say by Maps: the call goes on. Checked on the next turn, once
			// the interface controller has settled.
			Task {
				if self.template === template, interface.presentedTemplate !== template { hangUp() }
			}
		}

		private func follow(_ voice: VoiceSession, in template: CPVoiceControlTemplate) async {
			let clock = ContinuousClock()
			while !Task.isCancelled {
				// CarPlay drops state changes that come too fast, so repeat until the current one shows.
				while !Task.isCancelled, let state = HandsFreeCall.State(voice),
					template.activeStateIdentifier != state.rawValue
				{
					template.activateVoiceControlState(withIdentifier: state.rawValue)
					try? await clock.sleep(for: .milliseconds(300))
				}
				guard !Task.isCancelled else { break }
				let (stream, continuation) = AsyncStream<Void>.makeStream()
				withObservationTracking {
					_ = HandsFreeCall.State(voice)
				} onChange: {
					continuation.finish()
				}
				for await _ in stream {}
			}
		}

		private func controlState(_ state: HandsFreeCall.State, agentName: String) -> CPVoiceControlState {
			let control = CPVoiceControlState(
				identifier: state.rawValue, titleVariants: state.titles(agentName: agentName),
				image: UIImage(systemName: state.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 60)),
				repeats: false)
			control.actionButtons = state.actions.map { action in
				button(action.title, symbol: action.symbol) { [weak self] in self?.perform(action) }
			}
			return control
		}

		private func perform(_ action: HandsFreeCall.State.Action) {
			switch action {
			case .mute, .unmute: voice?.toggleMute()
			// The microphone is closed while the agent speaks, so this is how a driver cuts in.
			case .interrupt: voice?.interrupt()
			case .end: end()
			}
		}

		private func button(_ title: String, symbol: String, action: @escaping @MainActor () -> Void) -> CPButton {
			let button = CPButton(image: UIImage(systemName: symbol) ?? UIImage()) { _ in action() }
			button.title = title
			return button
		}

		private func end() {
			guard let template else { return }
			hangUp()
			Task { await dismiss(template) }
		}

		private func alert(_ titles: [String]) async {
			let ok = CPAlertAction(title: "OK", style: .cancel) { [weak self] _ in
				guard let self, let shown = interface.presentedTemplate else { return }
				Task { await self.dismiss(shown) }
			}
			_ = try? await interface.presentTemplate(CPAlertTemplate(titleVariants: titles, actions: [ok]), animated: true)
		}

		// The async forms throw; the plain ones raise an Objective-C exception when CarPlay refuses.
		private func dismiss(_ template: CPTemplate) async {
			guard interface.presentedTemplate === template else { return }
			_ = try? await interface.dismissTemplate(animated: true)
		}
	}
#endif
