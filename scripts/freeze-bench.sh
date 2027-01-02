#!/bin/bash
# freeze-bench.sh <device name|Mac> <ios prefix> <tests...>. Ends an app that stays over 90% CPU for 16 s (= frozen).
set -u; timeout_cmd() { perl -e 'alarm shift; exec @ARGV' "${LIMIT:-2700}" "$@"; }; DEV=$1; IOS=$2; shift 2; mkdir -p /Users/Shared/harelogs out
if [ "$DEV" = Mac ]; then D="platform=macOS,arch=$(uname -m)"; S="CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= CODE_SIGN_ENTITLEMENTS="
else U=$(xcrun simctl list devices available | sed -n "/-- iOS $IOS/,/^--.*$/p" | awk '/^-- /{n++} n<2' | grep -E "^ +$DEV \(" | head -1 | grep -oE '[0-9A-F-]{36}'); [ -n "$U" ] || { xcrun simctl list devices available; exit 9; }
 xcrun simctl boot $U; LIMIT=600 timeout_cmd xcrun simctl bootstatus $U -b | tail -2; D="platform=iOS Simulator,id=$U"; S="CODE_SIGNING_ALLOWED=NO"; fi
O=(); for t in "$@"; do O+=("-only-testing:HareUITests/$t"); done; touch out/frozen
( n=0; while [ ! -f out/done ]; do p=$(pgrep -f "/Hare.app/(Contents/MacOS/)?Hare" | tail -1); c=0; [ -n "$p" ] && c=$(ps -o %cpu= -p $p | tr -d ' '); c=${c%.*}; if [ "${c:-0}" -gt 90 ]; then n=$((n+1)); else n=0; fi
  if [ $n -ge 12 ]; then ps -o args= -p $p | grep -oE "XLabel [A-Za-z0-9]+" >> out/frozen; sample $p 1 -file out/sample-$(date +%s).txt >/dev/null 2>&1; kill -9 $p; n=0; fi; sleep 2; done ) &
cd apps/apple; timeout_cmd xcodebuild test -project Hare.xcodeproj -scheme Hare -destination "$D" -derivedDataPath "$RUNNER_TEMP/dd" -resultBundlePath "$RUNNER_TEMP/r.xcresult" "${O[@]}" -test-timeouts-enabled YES -test-iterations ${ITER:-1} -default-test-execution-time-allowance 180 -maximum-test-execution-time-allowance 240 $S > ../../out/log.txt 2>&1; rc=$?; cd ../..; touch out/done; xcrun xcresulttool export attachments --path "$RUNNER_TEMP/r.xcresult" --output-path out/shots >/dev/null 2>&1
{ echo "### $DEV $IOS rc=$rc"; grep -E "error:" out/log.txt | grep -v "HareUITests\." | head -6 | cut -c1-250
for t in "$@"; do echo "RESULT $DEV $IOS $t frozen=$(grep -c "XLabel ${t#*/}\$" out/frozen) $(grep -oE "HareUITests.${t%/*} ${t#*/}\]' (passed|failed|skipped) \([0-9.]+" out/log.txt | sed "s/.*' //" | tr '\n' ';') $(grep -E "${t%/*} ${t#*/}\] :" out/log.txt | sed 's/.*\] : //' | cut -c1-110 | sort | uniq -c | tr '\n' '|')"; done; grep -h "^PROOF" out/log.txt | sort | uniq -c; } | tee -a "$GITHUB_STEP_SUMMARY"; true
if [ "$DEV" = Mac ]; then (cd apps/apple && timeout_cmd swift test --package-path HareKit 2>&1 | tail -25 | sed "s/^/RESULT unit /"); fi; true
