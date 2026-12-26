import AuthenticationServices
import HareKit
import SwiftUI

/// The Watch and TV apps' root: web sign-in until there is a session, then `content`.
struct CompanionRootView<Content: View>: View {
	@Environment(AppModel.self) private var model
	@ViewBuilder let content: Content

	var body: some View {
		Group {
			if model.isSignedIn {
				content
			} else {
				CompanionSignInView()
			}
		}
		.task { await model.restore() }
	}
}

/// Signs in through hare-web's sign-in page, which offers GitHub and Apple. watchOS shows the page on the watch;
/// tvOS hands it to a nearby iPhone or iPad.
private struct CompanionSignInView: View {
	@Environment(AppModel.self) private var model
	@Environment(\.webAuthenticationSession) private var webAuthenticationSession

	var body: some View {
		ContentUnavailableView {
			Label("Hare", systemImage: "hare")
		} description: {
			if let error = model.errorMessage {
				Text(error).foregroundStyle(.red)
			} else {
				Text("Sign in to see your organization's agents.")
			}
		} actions: {
			Button("Sign In") {
				let session = webAuthenticationSession
				Task {
					await model.signIn { url, scheme in
						try await session.authenticate(using: url, callbackURLScheme: scheme)
					}
				}
			}
			.disabled(model.isSigningIn)
		}
		// Keep the sign-in card readable on a TV and unchanged on the watch.
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
	}
}
