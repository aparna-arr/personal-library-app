#!/bin/sh
# Build the signed Android app into a folder, to install on a phone without a cable.
# Usage: tools/build-apk.sh KEYSTORE OUTPUT_DIR
#
# Android accepts an update only when it is signed with the same key as the installed app,
# so this never creates a key. The key is private: keep it out of this repository.
# Set up a machine first with tools/setup-sdk.sh and npm ci.
set -eu
[ $# -eq 2 ] || { echo "Usage: $0 KEYSTORE OUTPUT_DIR" >&2; exit 2; }
[ -f "$1" ] || { echo "Signing key not found: $1. An APK signed with a new key would not install over the existing app." >&2; exit 1; }
LIBRARY_KEYSTORE="$(realpath "$1")"
export LIBRARY_KEYSTORE
mkdir -p "$2"
OUT="$(cd "$2" && pwd)"
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"

[ -z "$(git status --porcelain --untracked-files=no)" ] ||
    { echo "Uncommitted changes: commit first, so the version matches the code." >&2; exit 1; }

npm run build:android
(cd android && ./gradlew :app:assembleRelease)

APK="android/app/build/outputs/apk/release/app-release.apk"
SIGNER="$(ls "$ANDROID_HOME"/build-tools/*/apksigner | sort -V | tail -1)"
"$SIGNER" verify --print-certs "$APK" | grep 'SHA-256' | head -1
DEST="$OUT/my-library-$(git rev-parse --short=7 HEAD).apk"
cp "$APK" "$DEST"
echo "Built $DEST"
