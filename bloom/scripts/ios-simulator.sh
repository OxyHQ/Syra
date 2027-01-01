#!/usr/bin/env bash
# Temporary backport of the routeHref hunk from OxyHQ/Bloom
# ab4766f7da7dd0e7c9a58846315eac61b26d51c4 (runtime/ios/Sources/BloomUI/Nodes/Navigation.swift).
# The additional simulator fixes are local to Syra and target Bloom 2.8.0.
set -euo pipefail
case "$1" in
  listener) name=Syra ;;
  studio) name=SyraStudio ;;
  *) exit 2 ;;
esac
cd "$(dirname "$0")/../$1"
../toolchain/node_modules/.bin/bloom build ios --generate
destination="$PWD/.bloom/dist/ios/simulator"
fixes="$PWD/../scripts"
cd .bloom/native/ios
patch -f -F 0 -p0 < "$fixes/ios-route.patch"
patch -f -F 0 -p0 < "$fixes/ios-dialog.patch"
if [[ "$1" == listener ]]; then
  patch -f -F 0 -p0 < "$fixes/ios-media-width.patch"
  patch -f -F 0 -p0 < "$fixes/ios-shell.patch"
fi
# Match the runner's simulator architecture. No device or distribution target.
xcodebuild -quiet -project "$name.xcodeproj" -scheme "$name" -configuration Debug \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$PWD/DerivedData" \
  "ARCHS=$(uname -m)" "CONFIGURATION_BUILD_DIR=$destination" build
test -x "$destination/$name.app/$name"
echo "$name simulator build succeeded"
