import HareKit
import Observation
import RiveRuntime
import SwiftUI

#if os(macOS)
	private typealias PlatformColor = NSColor
#else
	private typealias PlatformColor = UIColor
#endif

/// The `obsidian` Persona animation from AI Elements, the file the web loads. It has no published
/// licence (vercel/ai-elements#471), so it is fetched at run time from upstream and never shipped.
@MainActor
@Observable
final class PersonaAsset {
	static let shared = PersonaAsset()
	private static let address = "https://ejiidnob33g9ap1r.public.blob.vercel-storage.com/obsidian-2.0.riv"

	private(set) var file: RiveFile?
	@ObservationIgnored private var loading: Task<Void, Never>?

	/// Loads the file once. A failure leaves the dot in place; the next persona to appear tries again.
	func load() async {
		guard file == nil else { return }
		if let loading { return await loading.value }
		let task = Task { file = await Self.fetch() }
		loading = task
		await task.value
		loading = nil
	}

	private static func fetch() async -> RiveFile? {
		guard let url = URL(string: address) else { return nil }
		let request = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad)
		guard let (data, response) = try? await URLSession.shared.data(for: request),
			(response as? HTTPURLResponse)?.statusCode == 200,
			let file = try? RiveFile(data: data, loadCdn: false),
			// The runtime traps on a file without a state machine, so check before showing it.
			(try? file.artboard().defaultStateMachine()) != nil
		else { return nil }
		return file
	}
}

/// One mounted orb. Rive's newer runtime has no state machine inputs, which is how this file takes its
/// state, so this uses the older view model API.
struct RivePersona: View {
	let file: RiveFile
	let color: PersonaColor
	let state: PersonaState
	let isStill: Bool
	@State private var player: PersonaPlayer?

	var body: some View {
		ZStack {
			if let player {
				player.view()
			}
		}
		.allowsHitTesting(false)
		.onAppear {
			guard player == nil else { return }
			let new = PersonaPlayer(file: file, color: color)
			new.show(state, isStill: isStill)
			player = new
		}
		.onChange(of: state) { _, state in player?.show(state, isStill: isStill) }
		.onChange(of: isStill) { _, isStill in player?.show(state, isStill: isStill) }
	}
}

private final class PersonaPlayer: RiveViewModel {
	/// How long a still orb plays before it holds its frame, long enough to fade in.
	private static let settleSeconds = 0.9
	private var isStill = false
	private var played = 0.0
	private var binding: RiveDataBindingViewModel.Instance?

	init(file: RiveFile, color: PersonaColor) {
		super.init(RiveModel(riveFile: file), stateMachineName: nil)
		riveModel?.enableAutoBind { [weak self] instance in
			instance.colorProperty(fromPath: "color")?.value = PlatformColor(color.tint)
			self?.binding = instance
		}
	}

	func show(_ state: PersonaState, isStill: Bool) {
		self.isStill = isStill
		played = 0
		// The orb's own `asleep` fades it away, so a resting agent is a dimmed, still `idle`.
		setInput("listening", value: state == .listening || state == .approval)
		setInput("thinking", value: state == .thinking || state == .tool)
		setInput("speaking", value: state == .speaking)
	}

	override func player(didAdvanceby seconds: Double, riveModel: RiveModel?) {
		super.player(didAdvanceby: seconds, riveModel: riveModel)
		guard isStill else { return }
		played += seconds
		if played >= Self.settleSeconds { pause() }
	}
}
