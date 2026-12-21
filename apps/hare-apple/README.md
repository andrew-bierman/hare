# Hare for iPhone, iPad and Mac

One SwiftUI app for iOS, iPadOS and macOS (`docs/revamp/03-m1-plan.md` §6b, units S0–S5). Stock SwiftUI at
defaults, no custom styling. `Hare/` holds the views; `HareKit/` (a local Swift package) holds models, the client
and app state, with the tests. The app runs on `StubHareClient` until S0 lands the real client.

## Build and test (headless, Xcode 16+)

```sh
cd apps/hare-apple

# Unit tests (HareKit)
swift test --package-path HareKit

# iOS Simulator
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build

# macOS
xcodebuild -project Hare.xcodeproj -scheme Hare -jobs 3 \
  -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO build
```

Open `Hare.xcodeproj` in Xcode to run it. The project carries no signing team; pick your own in Xcode to run on a
device. The app is not in CI yet (S1 adds a macOS job).
