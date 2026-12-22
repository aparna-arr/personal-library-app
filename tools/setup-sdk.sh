#!/bin/sh
# Install the Android SDK parts this project needs into $ANDROID_HOME (default ~/Android/Sdk). Safe to re-run.
# For machines without Android Studio. Needs access to dl.google.com.
set -eu
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
MGR="$SDK/cmdline-tools/latest/bin/sdkmanager"

if [ ! -x "$MGR" ]; then
    TMP="$(mktemp -d)"
    trap 'rm -rf "$TMP"' EXIT
    ZIP="$(curl -fsSL https://dl.google.com/android/repository/repository2-3.xml |
        grep -o 'commandlinetools-linux-[0-9]*_latest\.zip' | sort -t- -k3 -n | tail -1)"
    [ -n "$ZIP" ] || { echo "Could not find the SDK command-line tools" >&2; exit 1; }
    curl -fsSL -o "$TMP/tools.zip" "https://dl.google.com/android/repository/$ZIP"
    unzip -q "$TMP/tools.zip" -d "$TMP"
    mkdir -p "$SDK/cmdline-tools"
    mv "$TMP/cmdline-tools" "$SDK/cmdline-tools/latest"
fi

yes 2>/dev/null | "$MGR" --sdk_root="$SDK" --licenses >/dev/null || true
"$MGR" --sdk_root="$SDK" "platform-tools" "platforms;android-37.0" "build-tools;36.0.0" >/dev/null
echo "SDK ready: $SDK"
