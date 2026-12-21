#!/bin/sh
# Archive Hare, export it for App Store Connect and upload it to TestFlight.
#
# Needs an App Store Connect API key (Admin or App Manager):
#   ASC_KEY_PATH   path to AuthKey_<KEYID>.p8
#   ASC_KEY_ID     the key id
#   ASC_ISSUER_ID  the issuer id
# Optional:
#   PLATFORMS      "ios macos" (default) or one of them
#   BUILD_NUMBER   CFBundleVersion (default: UTC timestamp, YYYYMMDDHHMM)
#   DEVELOPMENT_TEAM  overrides the team in the project
#   DERIVED_DATA   default ~/.cache/hare-apple/DerivedData
#   OUT_DIR        archives and exports, default ~/.cache/hare-apple/testflight
set -eu

: "${ASC_KEY_PATH:?set ASC_KEY_PATH}" "${ASC_KEY_ID:?set ASC_KEY_ID}" "${ASC_ISSUER_ID:?set ASC_ISSUER_ID}"
cd "$(dirname "$0")/.."

PLATFORMS=${PLATFORMS:-ios macos}
BUILD_NUMBER=${BUILD_NUMBER:-$(date -u +%Y%m%d%H%M)}
DERIVED_DATA=${DERIVED_DATA:-$HOME/.cache/hare-apple/DerivedData}
OUT_DIR=${OUT_DIR:-$HOME/.cache/hare-apple/testflight}/$BUILD_NUMBER
mkdir -p "$OUT_DIR"

set -- -allowProvisioningUpdates \
	-authenticationKeyPath "$ASC_KEY_PATH" \
	-authenticationKeyID "$ASC_KEY_ID" \
	-authenticationKeyIssuerID "$ASC_ISSUER_ID"
team_override=${DEVELOPMENT_TEAM:+DEVELOPMENT_TEAM=$DEVELOPMENT_TEAM}

cat >"$OUT_DIR/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>method</key><string>app-store-connect</string>
	<key>destination</key><string>upload</string>
	<key>signingStyle</key><string>automatic</string>
	<key>manageAppVersionAndBuildNumber</key><false/>
	<key>uploadSymbols</key><true/>
</dict>
</plist>
PLIST

for platform in $PLATFORMS; do
	case $platform in
	ios) destination='generic/platform=iOS' ;;
	macos) destination='generic/platform=macOS' ;;
	*) echo "unknown platform: $platform" >&2; exit 2 ;;
	esac
	archive="$OUT_DIR/Hare-$platform.xcarchive"
	echo "==> archive $platform (build $BUILD_NUMBER)"
	nice -n 10 xcodebuild -project Hare.xcodeproj -scheme Hare -configuration Release -jobs 3 \
		-derivedDataPath "$DERIVED_DATA" -destination "$destination" -archivePath "$archive" \
		"$@" CURRENT_PROJECT_VERSION="$BUILD_NUMBER" $team_override archive
	echo "==> export and upload $platform"
	xcodebuild -exportArchive -archivePath "$archive" -exportPath "$OUT_DIR/export-$platform" \
		-exportOptionsPlist "$OUT_DIR/ExportOptions.plist" "$@"
done
echo "==> uploaded build $BUILD_NUMBER for: $PLATFORMS"
