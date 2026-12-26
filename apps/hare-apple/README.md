# Hare for iPhone, iPad, Mac, Apple Watch and Apple TV

One SwiftUI app for iOS, iPadOS and macOS, plus small Watch and TV apps on the same `HareKit` (`docs/revamp/03-m1-plan.md` §6b, units S0–S5). Stock SwiftUI at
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

### Large displays, iPhone Duo and folds

Layout follows the width SwiftUI proposes and the current size classes, never device checks, orientation or global
screen bounds. On iOS, `AppTabView` uses `TabView` with `.sidebarAdaptable` so compact iPhone keeps its Home, Agents
and Account tabs while iPad and a wide or unfolded Duo show a sidebar that also lists Members and Usage. Home and
Agents sit in `AgentSplitView`, a `NavigationSplitView` that collapses to a single pushed column on compact width
and shows the list beside the chat on regular width; the Mac uses `AppSplitView`. Folding to compact returns to
the list and unfolding restores the selected chat.

`HareKit`'s `AdaptiveLayoutMetrics` / `makeLayoutMetrics(width:widthClass:isAccessibilitySize:)` holds the shared
layout math, with unit tests in `HareKit/Tests/HareKitTests/AdaptiveLayoutMetricsTests.swift`. Long lists, forms
and sign-in content (Home, Agents, Account, Members/Usage, Sign-in, agent settings and Memory) cap their readable
measure at 700pt and center on wide screens; `ConnectedAppsView` reflows its server rows into a two-column,
row-major grid once two readable columns and their gutter fit (280pt minimum per row, leaving room for list insets). Compact width and accessibility Dynamic Type sizes
always stay in one column, and controls remain reachable on compact iPhones. Safe areas around folds and camera
regions are left to the system containers and directional safe areas rather than measured and re-applied.

`HareUITests` keeps the compact-width flows and adds regular-width coverage in `AdaptiveLayoutUITests.swift`
(Home sections, org pages, Connected Apps actions and agent settings). Regular-width tests skip on compact
iPhones; the other UI test files skip on regular width.

Voice (S3) is `agents/voice` protocol v1 on a second socket to the same agent, with its own connect token.
The call button shows only when `getSettings` says the agent's voice is on. `VoiceSession` sends the
microphone as PCM16 mono 16 kHz (`AVAudioEngine` with voice processing for echo cancellation, and the
`voiceChat` audio session mode on iOS, resampled by `LinearResampler`), plays the agent's speech through
`AVAudioPlayerNode` in the format `audio_config` names (pcm16 directly; mp3, which HareChat sends today,
through `AVAudioFile`), and interrupts the agent when you talk over it. `VoiceFixtureTests` replays the
recorded call in `fixtures/protocol/voice.json`.

## Apple Watch and Apple TV

`HareWatch/` (watchOS 11) and `HareTV/` (tvOS 18) hold only views; `HareCompanion/` has the sign-in and run-state
views both compile. Models, client, `ChatSession`, `AgentRunState` and `TranscriptEntry` come from `HareKit`. Agent
settings live in the `HareSettingsKit` package, which only `Hare` links: json-render does not build for watchOS.
Each app signs in by itself on hare-web's sign-in page: on the watch directly, on Apple TV through a nearby iPhone
or iPad.

- **HareWatch** lists agents with their status, shows an agent's run state and newest messages, and sends a prompt
  typed or dictated in the system keyboard. watchOS refuses WebSockets to ordinary apps on a real watch, although
  **the simulator allows them** (Apple TN3135), so `APIClient` gives it `HTTPChatSocket`: the same `ChatSession`,
  fed by polling `GET /agents/{agent}/{name}/get-messages` and sending through `POST …/runs` with `thread: "main"`.
  Replies arrive whole, a turn started on another device shows as "No Reply Yet" until its reply is stored, and
  stopping, retrying and approvals need another device.
- **HareTV** is a read-only monitor: a card per agent with its live state, and a transcript to read from the couch.

The iOS app contains HareWatch, so a TestFlight build installs both; the Mac app does not
(`scripts/check-watch-embedded.sh`, run in CI). HareTV has its layered icon and top shelf images, made from the iOS
icon by `scripts/make-tv-icon.py`. What is left is done in App Store Connect by the account owner:

- **Watch:** nothing to create, since it ships inside the iOS app. Add watch screenshots before App Store review. The
  first archive needs the App ID `com.biermancollective.hare.watchkitapp`, which cloud-managed signing registers if
  the API key has the Admin role.
- **TV:** add the tvOS platform to the Hare app record, then archive the `HareTV` scheme. The TestFlight workflow
  does not upload it yet.

## CarPlay (off by default)

`Hare/CarPlay/` is a scaffold: the agents as a list, and a voice call with the chosen one. It needs iOS 26.4 and the
`com.apple.developer.carplay-voice-based-conversation` entitlement, which Apple grants per app on request; claiming
it without the grant breaks signing. The `ENABLE_CARPLAY` build setting is therefore `0`, and default builds have no
CarPlay code, scene or entitlement (`scripts/check-carplay-off.sh`, run in CI). To try it in the simulator:

```sh
xcodebuild -project Hare.xcodeproj -scheme Hare -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=iOS Simulator' ENABLE_CARPLAY=1 build
```

`ENABLE_CARPLAY=1` defines the Swift condition of the same name and switches to `Config/Info-CarPlay.plist` and
`Config/Hare-CarPlay.entitlements`, on iOS only. Keep those two in step with the default files. Once Apple grants the
entitlement, change the setting in the `Hare` target.

## Build and test (headless, Xcode 16+)

```sh
cd apps/hare-apple

# Unit tests
swift test --package-path HareKit
swift test --package-path HareSettingsKit

# iOS Simulator
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

# macOS
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build

# Apple Watch and Apple TV
xcodebuild -project Hare.xcodeproj -scheme HareWatch -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=watchOS Simulator' CODE_SIGNING_ALLOWED=NO build
xcodebuild -project Hare.xcodeproj -scheme HareTV -jobs 3 -derivedDataPath ~/.cache/hare-apple/DerivedData \
  -destination 'generic/platform=tvOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

`HareUITests` launches the Debug build on sample data with `-HareStubData YES`; CI runs it on an iPhone
simulator, an iPad simulator and the Mac. A test for the other layout skips itself: `SplitViewUITests` covers the
side-by-side layout on the iPad and the Mac, and `AdaptiveLayoutUITests` the iPad's wide pages.
Add `-HareStubMcpServers YES` for connected apps in each state, `-HareStubThread YES` for a sample thread,
`-HareStubDeleteAccountFails YES` to have account deletion refused, `-HareStubFirstReplyFails YES` to have the first
reply fail, or `-HareStubActivity sample` for a busy week on Home (`unsupported` acts as a server without the activity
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
