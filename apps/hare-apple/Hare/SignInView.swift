@preconcurrency import AuthenticationServices
import Foundation
import HareKit
import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Sign-in with GitHub through hare-web in an `ASWebAuthenticationSession` (SwiftUI's
/// `WebAuthenticationSession`), or with Apple natively through `ASAuthorizationController`.
/// Both end in hare-web's `hare-apple` OAuth flow, returning to the app on `hare://oauth/callback`.
struct SignInView: View {
	@Environment(AppModel.self) private var model
	@Environment(\.webAuthenticationSession) private var webAuthenticationSession

	var body: some View {
		ContentUnavailableView {
			Label("Hare", systemImage: "hare")
		} description: {
			Text("Sign in to chat with your organization's agents.")
			if let error = model.errorMessage {
				Text(error).foregroundStyle(.red)
			}
		} actions: {
			VStack(spacing: 12) {
				AppleSignInButton { result in
					switch result {
					case .success(let credential):
						Task { await model.signInWithApple(credential) }
					case .failure(let error):
						model.signInWithAppleFailed(error)
					}
				}
				.frame(width: 280, height: 44)
				.accessibilityLabel("Sign in with Apple")
				.disabled(model.isSigningIn)

				Button("Sign In with GitHub") {
					let session = webAuthenticationSession
					Task {
						await model.signIn { url, scheme in
							try await session.authenticate(using: url, callbackURLScheme: scheme)
						}
					}
				}
				.buttonStyle(.borderedProminent)
				.controlSize(.large)
				.disabled(model.isSigningIn)

				Button("Try Demo") {
					Task { await model.enterDemoMode() }
				}
				.buttonStyle(.bordered)
				.disabled(model.isSigningIn)
				.accessibilityIdentifier("tryDemoButton")
			}
			VStack(spacing: 6) {
				Text(
					"Chat and voice data may be sent to third-party AI providers, subject to their terms and privacy policies."
				)
				.font(.footnote)
				.foregroundStyle(.secondary)
				.multilineTextAlignment(.center)
				Link("Privacy Policy", destination: model.webURL.appending(path: "privacy"))
					.font(.footnote)
			}
			.padding(.top, 8)
			.frame(maxWidth: 360)
		}
		.frame(maxWidth: AdaptiveLayoutMetrics.defaultReadableWidth)
		.frame(maxWidth: .infinity)
	}
}

/// The native `ASAuthorizationAppleIDButton`, running an `ASAuthorizationAppleIDProvider` request.
private struct AppleSignInButton: View {
	let onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void

	var body: some View {
		AppleIDButtonRepresentable(onCompletion: onCompletion)
	}
}

#if canImport(UIKit)
	private struct AppleIDButtonRepresentable: UIViewRepresentable {
		let onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void
		@Environment(\.isEnabled) private var isEnabled

		func makeCoordinator() -> AppleSignInCoordinator {
			AppleSignInCoordinator(onCompletion: onCompletion)
		}

		func makeUIView(context: Context) -> ASAuthorizationAppleIDButton {
			let button = ASAuthorizationAppleIDButton(type: .signIn, style: .black)
			context.coordinator.anchorView = button
			button.addTarget(
				context.coordinator, action: #selector(AppleSignInCoordinator.start(_:)), for: .touchUpInside)
			return button
		}

		func updateUIView(_ button: ASAuthorizationAppleIDButton, context: Context) {
			context.coordinator.onCompletion = onCompletion
			context.coordinator.anchorView = button
			button.isEnabled = isEnabled
		}
	}
#elseif canImport(AppKit)
	private struct AppleIDButtonRepresentable: NSViewRepresentable {
		let onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void
		@Environment(\.isEnabled) private var isEnabled

		func makeCoordinator() -> AppleSignInCoordinator {
			AppleSignInCoordinator(onCompletion: onCompletion)
		}

		func makeNSView(context: Context) -> ASAuthorizationAppleIDButton {
			let button = ASAuthorizationAppleIDButton(type: .signIn, style: .black)
			context.coordinator.anchorView = button
			button.target = context.coordinator
			button.action = #selector(AppleSignInCoordinator.start(_:))
			return button
		}

		func updateNSView(_ button: ASAuthorizationAppleIDButton, context: Context) {
			context.coordinator.onCompletion = onCompletion
			context.coordinator.anchorView = button
			button.isEnabled = isEnabled
		}
	}
#endif

/// Starts the system Sign in with Apple request and hands back the identity token plus its nonce.
@MainActor
private final class AppleSignInCoordinator: NSObject, ASAuthorizationControllerDelegate,
	ASAuthorizationControllerPresentationContextProviding {

	var onCompletion: @MainActor (Result<AppleSignInCredential, any Error>) -> Void
	weak var anchorView: ASAuthorizationAppleIDButton?
	private var controller: ASAuthorizationController?
	private var pendingNonce: String?

	init(onCompletion: @escaping @MainActor (Result<AppleSignInCredential, any Error>) -> Void) {
		self.onCompletion = onCompletion
	}

	@objc func start(_ sender: Any?) {
		guard controller == nil else { return }
		let nonce = AppleSignIn.makeNonce()
		pendingNonce = nonce
		let request = ASAuthorizationAppleIDProvider().createRequest()
		request.requestedScopes = [.fullName, .email]
		request.nonce = AppleSignIn.hashedNonce(nonce)
		let controller = ASAuthorizationController(authorizationRequests: [request])
		controller.delegate = self
		controller.presentationContextProvider = self
		self.controller = controller
		controller.performRequests()
	}

	func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
		if let window = anchorView?.window {
			return window
		}
		#if canImport(UIKit)
			let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
			let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first
			return scene?.windows.first(where: \.isKeyWindow) ?? scene?.windows.first
				?? UIWindow(frame: .zero)
		#elseif canImport(AppKit)
			return NSApp.keyWindow ?? NSApp.mainWindow ?? NSApp.windows.first(where: \.isVisible)
				?? NSWindow(contentRect: .zero, styleMask: [], backing: .buffered, defer: false)
		#endif
	}

	func authorizationController(
		controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization
	) {
		let nonce = pendingNonce
		self.controller = nil
		pendingNonce = nil
		guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential else {
			onCompletion(.failure(SignInError.tokenRequestFailed("Apple did not return an Apple ID credential")))
			return
		}
		guard let tokenData = credential.identityToken,
			let token = String(data: tokenData, encoding: .utf8), !token.isEmpty
		else {
			onCompletion(.failure(SignInError.tokenRequestFailed("Apple did not return an identity token")))
			return
		}
		onCompletion(
			.success(
				AppleSignInCredential(
					identityToken: token,
					nonce: nonce,
					email: credential.email,
					firstName: credential.fullName?.givenName,
					lastName: credential.fullName?.familyName)))
	}

	func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: any Error) {
		self.controller = nil
		pendingNonce = nil
		onCompletion(.failure(AppleSignIn.mappedError(error)))
	}
}

#Preview {
	SignInView()
		.environment(AppModel(client: StubHareClient()))
}
