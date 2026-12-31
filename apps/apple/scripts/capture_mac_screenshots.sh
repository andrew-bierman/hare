#!/usr/bin/env bash
# Captures the Mac App Store screenshots (1440x900) from a Debug build running on StubHareClient
# sample data. Opens windows and switches the system appearance, so run it on a CI Mac
# (.github/workflows/mac-screenshots.yml), not on a Mac someone is using.
set -euo pipefail

APP="${1:?usage: capture_mac_screenshots.sh <Hare.app> <output dir>}"
OUT="${2:?usage: capture_mac_screenshots.sh <Hare.app> <output dir>}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d "${RUNNER_TEMP:?run this on CI}/mac-shots.XXXXXX")"
mkdir -p "$OUT"

swiftc "$SCRIPT_DIR/mac_window_id.swift" -o "$WORK/window-id"
swiftc "$SCRIPT_DIR/mac_compose_screenshot.swift" -o "$WORK/compose"

capture() {
	local file="$1" title="$2" appearance="$3"
	shift 3
	local dark=false
	[[ "$appearance" == dark ]] && dark=true
	osascript -e "tell application \"System Events\" to tell appearance preferences to set dark mode to $dark"
	"$APP/Contents/MacOS/Hare" \
		-HareStubData YES -HareStubActivity sample -HareStubThread YES -HareStubMcpServers YES \
		-HareAIDataSharingAcknowledged YES -ApplePersistenceIgnoreState YES \
		-AppleLanguages "(en)" -AppleLocale en_US "$@" >"$WORK/app.log" 2>&1 &
	local pid=$!
	sleep 8
	osascript -e "tell application \"System Events\" to set frontmost of (first process whose unix id is $pid) to true"
	sleep 2
	local window
	window="$("$WORK/window-id" "$pid")"
	screencapture -x -o -l "$window" "$WORK/$file"
	kill "$pid"
	wait "$pid" 2>/dev/null || true
	"$WORK/compose" "$WORK/$file" "$OUT/$file" "$title" "$appearance"
}

capture 01-home.png "Your agents at a glance" light -HareSection home -HareSelectAgent agent_assistant
capture 02-chat.png "Chat with tool-using agents" light -HareSelectAgent agent_assistant
capture 03-settings.png "Models, tools and controls" light -HareSelectAgent agent_assistant -HareShowSettings YES
capture 04-dark.png "At home in Dark Mode" dark -HareSelectAgent agent_assistant
