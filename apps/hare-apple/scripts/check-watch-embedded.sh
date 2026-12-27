#!/usr/bin/env bash
# Fails unless the built iOS app contains the watch app that belongs to it, or, with --absent, unless the
# macOS app contains none.
# usage: check-watch-embedded.sh [--absent] path/to/Hare.app
set -euo pipefail

if [[ "$1" == --absent ]]; then
	[[ -d "$2" ]] || { echo "$2 was not built" >&2; exit 1; }
	found=$(find "$2" -name '*Watch*.app')
	[[ -z "$found" ]] || { echo "The macOS app must not contain $found" >&2; exit 1; }
	echo 'The macOS app contains no watch app.'
	exit
fi

app=$1
watch=$app/Watch/HareWatch.app
[[ -d "$watch" ]] || { echo "$watch is missing" >&2; exit 1; }

value() { plutil -extract "$2" raw -o - "$1/Info.plist"; }
# same NAME WATCH_KEY APP_KEY
same() {
	local ours theirs
	ours=$(value "$watch" "$2")
	theirs=$(value "$app" "$3")
	[[ "$ours" == "$theirs" ]] || { echo "Watch $1 is '$ours', the app has '$theirs'" >&2; exit 1; }
}
same 'companion id' WKCompanionAppBundleIdentifier CFBundleIdentifier
same version CFBundleShortVersionString CFBundleShortVersionString
same 'build number' CFBundleVersion CFBundleVersion
echo "The iOS app contains HareWatch $(value "$watch" CFBundleShortVersionString)."
