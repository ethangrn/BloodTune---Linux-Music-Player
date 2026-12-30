#!/usr/bin/env bash
# Installs what Bloodtune needs, builds it and adds a `bloodtune` command.
# Run it from anywhere:  bash setup.sh
set -euo pipefail

BLOOD_VERSION=0.0.26
WGPU_VERSION=v29.0.0.0
here="$(cd "$(dirname "$0")" && pwd)"
sudo=""; [ "$(id -u)" -eq 0 ] || sudo=sudo
say() { printf '\n== %s\n' "$*"; }
die() { printf '\nsetup: %s\n' "$*" >&2; exit 1; }

case "$(uname -m)" in
  x86_64) arch=x86_64 ;;
  aarch64|arm64) arch=aarch64 ;;
  *) die "Blood has no build for $(uname -m)" ;;
esac

say "Installing system packages (asks for your password)"
if command -v apt-get >/dev/null; then
  $sudo apt-get update -qq || true
  $sudo apt-get install -y curl unzip libwayland-dev libxcb1-dev libxcb-randr0-dev \
    libxkbcommon-dev libxkbcommon-x11-dev libfreetype-dev libharfbuzz-dev \
    libfontconfig-dev libdbus-1-dev libvulkan1 mesa-vulkan-drivers git pulseaudio-utils xvfb wl-clipboard xclip pipewire pipewire-pulse
  $sudo apt-get install -y clang-19 || $sudo apt-get install -y clang
elif command -v dnf >/dev/null; then
  $sudo dnf install -y clang curl unzip wayland-devel libxcb-devel libxkbcommon-devel \
    libxkbcommon-x11-devel freetype-devel harfbuzz-devel fontconfig-devel dbus-devel \
    vulkan-loader mesa-vulkan-drivers xorg-x11-server-Xvfb git pulseaudio-utils wl-clipboard xclip pipewire pipewire-utils pipewire-pulseaudio
elif command -v pacman >/dev/null; then
  $sudo pacman -S --needed --noconfirm base-devel clang curl unzip wayland libxcb libxkbcommon \
    libxkbcommon-x11 freetype2 harfbuzz fontconfig dbus vulkan-icd-loader xorg-server-xvfb git libpulse wl-clipboard xclip pipewire
  # The equalizer needs PipeWire to be the sound server. Swapping out PulseAudio
  # is the user's call, so it is only mentioned.
  if pacman -Qq pulseaudio >/dev/null 2>&1; then
    echo "Note: you run PulseAudio, so the equalizer will not work."
  else
    $sudo pacman -S --needed --noconfirm pipewire-pulse
  fi
else
  die "I only know apt, dnf and pacman. Tell Claude which Linux you use."
fi

cc="$(command -v clang-19 || command -v clang)" || die "clang is not installed"
major="$("$cc" -dumpversion | cut -d. -f1)"
[ "$major" -ge 19 ] || die "need clang 19 or newer, found $major. Tell Claude which Linux you use."

if [ ! -e /usr/local/lib/libwgpu_native.so ]; then
  say "Installing the graphics library (wgpu-native $WGPU_VERSION)"
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/w.zip" \
    "https://github.com/gfx-rs/wgpu-native/releases/download/$WGPU_VERSION/wgpu-linux-$arch-release.zip"
  unzip -q "$tmp/w.zip" -d "$tmp/x"
  $sudo mkdir -p /usr/local/include/webgpu /usr/local/lib
  $sudo cp "$tmp"/x/include/webgpu/*.h /usr/local/include/webgpu/
  $sudo cp "$tmp"/x/lib/libwgpu_native.so /usr/local/lib/
  $sudo ldconfig
  rm -rf "$tmp"
fi

export PATH="$HOME/.blood/bin:$PATH"
if ! command -v blood >/dev/null; then
  say "Installing Blood $BLOOD_VERSION"
  tmp="$(mktemp -d)"
  curl -fsSL -o "$tmp/install.sh" \
    "https://raw.githubusercontent.com/anomalyco/blood/v$BLOOD_VERSION/tools/install/install.sh"
  sh "$tmp/install.sh" --version "$BLOOD_VERSION"
  rm -rf "$tmp"
fi

say "Building Bloodtune (the first build takes a few minutes)"
cd "$here"
BLOOD_CC="$cc" blood build -o bloodtune

chrome="$(command -v google-chrome || command -v google-chrome-stable || true)"

mkdir -p "$HOME/.local/bin"
{
  echo '#!/bin/sh'
  printf 'cd %q || exit 1\n' "$here"
  [ -n "$chrome" ] && printf 'export BLOODTUNE_CHROME="${BLOODTUNE_CHROME:-%s}"\n' "$chrome"
  echo 'exec ./bloodtune "$@"'
} > "$HOME/.local/bin/bloodtune"
chmod +x "$HOME/.local/bin/bloodtune"

# The app menu entry and, where there is a desktop folder, a desktop icon.
icons="$HOME/.local/share/icons"
apps="$HOME/.local/share/applications"
mkdir -p "$icons" "$apps"
cp "$here/assets/bloodtune.png" "$icons/bloodtune.png"
cat > "$apps/bloodtune.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=BloodTune
Comment=Apple Music and Spotify player
Exec="$HOME/.local/bin/bloodtune"
Icon=$icons/bloodtune.png
Terminal=false
Categories=AudioVideo;Audio;Player;
ENTRY
if [ -d "$HOME/Desktop" ]; then
  cp "$apps/bloodtune.desktop" "$HOME/Desktop/"
  chmod +x "$HOME/Desktop/bloodtune.desktop"
fi

say "Done"
if [ -z "$chrome" ]; then
  echo "Google Chrome is missing. Install it from https://www.google.com/chrome and run this script again."
  echo "(Plain Chromium can't play protected music.)"
else
  echo "Start it with:  ~/.local/bin/bloodtune"
fi
