#!/usr/bin/env bash
# Temporary. ui.sh <iPhone|iPad|Mac> <light|dark> <only-testing>...
set -uo pipefail
device=$1 look=$2; shift 2
cd apps/apple
only=(); for t in "$@"; do only+=("-only-testing:HareUITests/$t"); done
if [[ $device == Mac ]]; then
  if [[ $look == dark ]]; then defaults write -g AppleInterfaceStyle Dark; else defaults delete -g AppleInterfaceStyle 2>/dev/null; fi
  destination="platform=macOS,arch=$(uname -m)"
  signing=(CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= CODE_SIGN_ENTITLEMENTS=)
else
  udid=$(xcrun simctl list devices available --json | DEVICE=$device python3 -c '
import json, os, sys
kind = os.environ["DEVICE"]
data = json.load(sys.stdin)["devices"]
version = lambda r: tuple(int(p) for p in r.split("iOS-")[-1].split("-") if p.isdigit())
_, _, devices = sorted((version(r), r, d) for r, d in data.items() if ".iOS-" in r and any(x.get("isAvailable") and kind in x["name"] for x in d))[-1]
print(next(x["udid"] for x in devices if x.get("isAvailable") and kind in x["name"]))')
  xcrun simctl boot "$udid" 2>/dev/null
  xcrun simctl bootstatus "$udid" -b >/dev/null
  xcrun simctl ui "$udid" appearance "$look"
  destination="platform=iOS Simulator,id=$udid"
  signing=(CODE_SIGNING_ALLOWED=NO)
fi
result="$RUNNER_TEMP/$device-$look.xcresult"
xcodebuild test -project Hare.xcodeproj -scheme Hare -destination "$destination" "${only[@]}" \
  -derivedDataPath "$RUNNER_TEMP/DerivedData" -resultBundlePath "$result" "${signing[@]}" > "$RUNNER_TEMP/$device-$look.log" 2>&1
status=$?
grep -E "^Test Case .* (passed|failed|skipped)|error:|\*\* TEST" "$RUNNER_TEMP/$device-$look.log" | head -60
xcrun xcresulttool export attachments --path "$result" --output-path "$RUNNER_TEMP/pictures/$device-$look"
exit $status
