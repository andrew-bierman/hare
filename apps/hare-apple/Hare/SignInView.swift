import HareKit
import SwiftUI

/// Placeholder: S0 replaces the button's action with GitHub sign-in through `ASWebAuthenticationSession`.
struct SignInView: View {
	@Environment(AppModel.self) private var model

	var body: some View {
		ContentUnavailableView {
			Label("Hare", systemImage: "hare")
		} description: {
			Text("Sign in to chat with your organization's agents.")
		} actions: {
			Button("Sign In with GitHub") {
				Task { await model.signIn() }
			}
			.buttonStyle(.borderedProminent)
		}
	}
}

#Preview {
	SignInView()
		.environment(AppModel(client: StubHareClient()))
}
