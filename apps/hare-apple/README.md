# Hare for iPhone, iPad and Mac

One SwiftUI app for iOS, iPadOS and macOS (`docs/revamp/03-m1-plan.md` §6b, units S0–S5). Stock SwiftUI at
defaults, no custom styling. `Hare/` holds the views; `HareKit/` (a local Swift package) holds models, the client
and app state, with the tests. [`AGENTS.md`](AGENTS.md) has the native SwiftUI / Apple HIG rules for its views.

Sign-in is GitHub through hare-web's OAuth provider: `ASWebAuthenticationSession` opens
`/api/auth/oauth2/authorize` (public client `hare-apple`, PKCE S256, callback `hare://oauth/callback`), the code
is exchanged for a JWT access token and a refresh token, and both live in the Keychain. `APIClient` calls
`/api/v1` with the access token as bearer. Its types mirror `packages/definition/schema/api-v1.schema.json`;
`ContractTests` checks them against that file. To sign in against a local hare-web, set `HARE_BASE_URL` in the
scheme's environment to its `BETTER_AUTH_URL`.

Sign in with Apple uses `AuthenticationServices` natively: `SignInView` requests an Apple ID credential with a
hashed nonce, sends the identity token to hare-web's `POST /api/auth/sign-in/social` id-token flow, then
completes the same `hare-apple` PKCE exchange so `/api/v1` receives the same bearer tokens. No Apple client id,
client secret or key is stored in the app; hare-web needs `APPLE_CLIENT_ID` and `APPLE_CLIENT_SECRET` (or the
`APPLE_TEAM_ID`/`APPLE_KEY_ID`/`APPLE_PRIVATE_KEY` key trio) plus `APPLE_APP_BUNDLE_IDENTIFIER` matching this
app's bundle id (`com.biermancollective.hare`). `Config/Hare.entitlements` carries the Sign in with Apple
capability.

Chat (S2) talks to the agent WebSocket directly (`docs/revamp/05-client-protocol.md`): `ChatSession` opens
`URLSessionChatSocket` with a fresh connect token on every connect and reconnect, and `MessageStreamReducer`
turns the streamed AI SDK chunks into `UIMessage` parts, as `ai`'s `processUIMessageStream` does. Parts the app
doesn't know render as raw JSON. `ProtocolFixtureTests` replays the frames recorded from real HareChat turns
in `apps/hare-agents/test/fixtures/protocol`.

Home leads with `GET /api/v1/orgs/{orgId}/activity`. `AppModel` keeps what it loads tagged with its org, so
switching never shows another org's numbers, and `HomeView` rereads it every 10 seconds only while a run is live
and Home is on screen. Triggers and statuses this version doesn't know decode as `.unknown`.

Agent settings are laid out by the server (`settings-layout.ts`). `SettingsArrangement` then puts identity,
instructions and the model first and moves tuning into "Advanced" disclosure groups. It only moves elements, so
a field it doesn't know stays where the server put it and a save sends the whole definition.

Voice (S3) is `agents/voice` protocol v1 on a second socket to the same agent, with its own connect token.
The call button shows only when `getSettings` says the agent's voice is on. `VoiceSession` sends the
microphone as PCM16 mono 16 kHz (`AVAudioEngine` with voice processing for echo cancellation, and the
`voiceChat` audio session mode on iOS, resampled by `LinearResampler`), plays the agent's speech through
`AVAudioPlayerNode` in the format `audio_config` names (pcm16 directly; mp3, which HareChat sends today,
through `AVAudioFile`), and interrupts the agent when you talk over it. `VoiceFixtureTests` replays the
recorded call in `fixtures/protocol/voice.json`.

## Build and test (headless, Xcode 16+)

```sh
cd apps/hare-apple

# Unit tests (HareKit)
swift test --package-path HareKit

# iOS Simulator
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

# macOS
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build
```

`HareUITests` launches the Debug build on sample data with `-HareStubData YES`; CI runs it on an iPhone simulator.
Add `-HareStubMcpServers YES` for connected apps in each state, `-HareStubDeleteAccountFails YES` to have
account deletion refused, `-HareStubFirstReplyFails YES` to have the first reply fail, or
`-HareStubActivity sample` for a busy week on Home (`unsupported` acts as a server without the activity
endpoint; the default is an org with no runs).

Open `Hare.xcodeproj` in Xcode to run it. Signing is automatic with the Bierman Collective team (`666HGMV2LU`);
bundle id `com.biermancollective.hare`.

## TestFlight

Run the **Hare Apple TestFlight** workflow (`.github/workflows/hare-apple-testflight.yml`, Actions → Run
workflow, or `gh workflow run hare-apple-testflight.yml -f platform=both`). It calls the shared
`andrew-bierman/.github/.github/workflows/apple-testflight.yml`, archives iOS and macOS, and uploads with
cloud-managed signing using `ExportOptions-AppStore.plist`. The build number is the workflow's run number;
bump `MARKETING_VERSION` in the project for a new version. Repo secrets: `APP_STORE_CONNECT_API_KEY_ID`,
`APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_API_KEY_BASE64` (base64 of the App Store Connect API
`.p8`, Admin or App Manager role).

The app icon comes from `scripts/make-icon.swift` (white `hare.fill` on orange); rerun it on a Mac and resize
the macOS sizes with `sips` to change it. `Hare/PrivacyInfo.xcprivacy` declares user content and user id
(app functionality, not tracking) and the `UserDefaults` reason; `Config/Info.plist` sets
`ITSAppUsesNonExemptEncryption = NO`.
