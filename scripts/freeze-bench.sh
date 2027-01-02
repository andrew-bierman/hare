#!/bin/bash
# freeze-bench.sh <device name|Mac> <ios prefix> <tests...>. Ends an app that stays over 90% CPU for 16 s (= frozen).
set -u; DEV=$1; IOS=$2; shift 2; mkdir -p /Users/Shared/harelogs out
if [ "$DEV" = Mac ]; then D="platform=macOS,arch=$(uname -m)"; S="CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= CODE_SIGN_ENTITLEMENTS="
else U=$(xcrun simctl list devices available | sed -n "/-- iOS $IOS/,/^--.*$/p" | awk '/^-- /{n++} n<2' | grep -E "^ +$DEV \(" | head -1 | grep -oE '[0-9A-F-]{36}'); [ -n "$U" ] || { xcrun simctl list devices available; exit 9; }
 xcrun simctl boot $U; xcrun simctl bootstatus $U -b >/dev/null; D="platform=iOS Simulator,id=$U"; S="CODE_SIGNING_ALLOWED=NO"; fi
O=(); for t in "$@"; do O+=("-only-testing:HareUITests/FreezeProbe/$t"); done; touch out/frozen
( n=0; while [ ! -f out/done ]; do p=$(pgrep -f "/Hare.app/(Contents/MacOS/)?Hare" | tail -1); c=0; [ -n "$p" ] && c=$(ps -o %cpu= -p $p | tr -d ' '); c=${c%.*}; if [ "${c:-0}" -gt 90 ]; then n=$((n+1)); else n=0; fi
  if [ $n -ge 8 ]; then ps -o args= -p $p | grep -oE "XLabel [A-Za-z]+" >> out/frozen; sample $p 1 -file out/sample-$(date +%s).txt >/dev/null 2>&1; kill -9 $p; n=0; fi; sleep 2; done ) &
cd apps/apple; xcodebuild test -project Hare.xcodeproj -scheme Hare -destination "$D" -derivedDataPath "$RUNNER_TEMP/dd" "${O[@]}" -test-timeouts-enabled YES -test-iterations ${ITER:-1} -default-test-execution-time-allowance 180 -maximum-test-execution-time-allowance 240 $S > ../../out/log.txt 2>&1; rc=$?; cd ../..; touch out/done
{ echo "### $DEV $IOS rc=$rc"; grep -E "error:" out/log.txt | grep -v "HareUITests.FreezeProbe" | head -4 | cut -c1-250
for t in "$@"; do f=$(grep -c "XLabel $t\$" out/frozen); echo "RESULT $DEV $IOS $t frozen=$f $(grep -oE "FreezeProbe $t\]' (passed|failed) \([0-9.]+" out/log.txt | sed "s/.*' //" | tr '\n' ';') $(grep -E "FreezeProbe $t\] :" out/log.txt | sed 's/.*\] : //' | head -1 | cut -c1-90)"; done; } | tee -a "$GITHUB_STEP_SUMMARY"
for f in /Users/Shared/harelogs/testLong*.log; do [ -f $f ] && awk -v n=$(basename $f .log) '/mount/{m=$1;l=0;t=0;k=0} /stall/{if($1-m<9){if($3>l)l=$3;t+=$3}else{if($3>k)k=$3;s+=$3}} /mem/{if($3>q)q=$3} END{print "RESULT LONG " n " open: longest stall " l " ms, total " t " ms; scrolling: longest " k " ms, total " s " ms; peak memory " q " MB"}' $f; done | tee -a "$GITHUB_STEP_SUMMARY"
cp -R /Users/Shared/harelogs out/ ; true
