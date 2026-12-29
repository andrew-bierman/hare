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

		init(interface: CPInterfaceController, model: AppModel) {
			self.interface = interface
			self.model = model
		}

		func start(_ agent: Agent) async {
			guard voice == nil, interface.presentedTemplate == nil else { return }
			// The disclosure is too long to agree to while driving, so the phone asks.
			guard UserDefaults.standard.bool(forKey: AIDataSharingConsent.acknowledgedKey) else {
				await alert([
					"Open Hare on iPhone and agree to AI data sharing first.",
					"Agree to AI data sharing on iPhone first.",
				])
				return
			}
			guard let voice = model.voiceSession(for: agent) else { return }
			let template = CPVoiceControlTemplate(
				voiceControlStates: CallState.allCases.map { controlState($0, agentName: agent.name) })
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
				while !Task.isCancelled, let state = CallState(voice), template.activeStateIdentifier != state.rawValue {
					template.activateVoiceControlState(withIdentifier: state.rawValue)
					try? await clock.sleep(for: .milliseconds(300))
				}
				guard !Task.isCancelled else { break }
				let (stream, continuation) = AsyncStream<Void>.makeStream()
				withObservationTracking {
					_ = CallState(voice)
				} onChange: {
					continuation.finish()
				}
				for await _ in stream {}
			}
		}

		private func controlState(_ state: CallState, agentName: String) -> CPVoiceControlState {
			let control = CPVoiceControlState(
				identifier: state.rawValue, titleVariants: state.titles(agentName: agentName),
				image: UIImage(systemName: state.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 60)),
				repeats: false)
			let end = button("End", symbol: "phone.down.fill") { [weak self] in self?.end() }
			let isMuted = state == .muted
			let mute = button(isMuted ? "Unmute" : "Mute", symbol: isMuted ? "mic.slash.fill" : "mic.fill") { [weak self] in
				self?.voice?.toggleMute()
			}
			control.actionButtons = state == .connecting ? [end] : [mute, end]
			return control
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

	/// What the call template shows; CarPlay allows at most five states.
	private enum CallState: String, CaseIterable, Sendable {
		case connecting, listening, thinking, speaking, muted

		/// Nil when no call is running, so the last state stays up until the template goes.
		@MainActor
		init?(_ voice: VoiceSession) {
			switch voice.phase {
			case .idle: return nil
			case .requestingMicrophone, .connecting: self = .connecting
			case .inCall:
				if voice.isMuted {
					self = .muted
				} else {
					switch voice.status {
					case .speaking: self = .speaking
					case .thinking: self = .thinking
					case .listening, .idle: self = .listening
					}
				}
			}
		}

		func titles(agentName: String) -> [String] {
			switch self {
			case .connecting: ["Connecting to \(agentName)…", "Connecting…"]
			case .listening: ["Listening"]
			case .thinking: ["Thinking…"]
			case .speaking: ["\(agentName) is speaking", "Speaking"]
			case .muted: ["Muted"]
			}
		}

		var symbol: String {
			switch self {
			case .connecting: "phone.arrow.up.right"
			case .listening: "waveform"
			case .thinking: "ellipsis"
			case .speaking: "speaker.wave.2"
			case .muted: "mic.slash"
			}
		}
	}
#endif
