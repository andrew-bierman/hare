#!/usr/bin/env bash
# Fails unless CarPlay is off by default and complete when asked for. Apple grants the CarPlay entitlement per
# app, so a default build that claims it cannot be signed for TestFlight.
set -euo pipefail
cd "$(dirname "$0")/.."

settings() {
	xcodebuild -project Hare.xcodeproj -scheme Hare -configuration Release -showBuildSettings \
		${DERIVED_DATA:+-derivedDataPath "$DERIVED_DATA"} "$@" 2>/dev/null
}
# expect NAME VALUE SETTINGS: the resolved build setting, whitespace trimmed.
expect() {
	local actual
	actual=$(sed -n "s/^ *$1 = *//p" <<<"$3" | head -1 | xargs)
	if [[ "$actual" != "$2" ]]; then
		echo "$1 is '$actual', expected '$2'" >&2
		exit 1
	fi
}

for destination in 'generic/platform=iOS' 'generic/platform=macOS'; do
	off=$(settings -destination "$destination")
	expect CODE_SIGN_ENTITLEMENTS Config/Hare.entitlements "$off"
	expect INFOPLIST_FILE Config/Info.plist "$off"
	expect SWIFT_ACTIVE_COMPILATION_CONDITIONS '' "$off"
	if [[ "$destination" == *iOS ]]; then
		expect INFOPLIST_KEY_UIApplicationSceneManifest_Generation YES "$off"
	fi
done
if grep -il carplay Config/Hare.entitlements Config/Info.plist; then
	echo 'The default entitlements and Info.plist must not mention CarPlay' >&2
	exit 1
fi

on=$(settings -destination 'generic/platform=iOS' ENABLE_CARPLAY=1)
expect CODE_SIGN_ENTITLEMENTS Config/Hare-CarPlay.entitlements "$on"
expect INFOPLIST_FILE Config/Info-CarPlay.plist "$on"
expect SWIFT_ACTIVE_COMPILATION_CONDITIONS ENABLE_CARPLAY "$on"
# A generated scene manifest would replace the one naming the CarPlay scene.
expect INFOPLIST_KEY_UIApplicationSceneManifest_Generation NO "$on"
echo 'CarPlay is off by default and on with ENABLE_CARPLAY=1.'
