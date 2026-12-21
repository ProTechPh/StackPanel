#!/usr/bin/env bash
# StackPanel — Remote One-Line Installer Bootstrapper
# Usage:
#   curl -fsSL https://stackpanel.astrixstudio.tech/release/install.sh | sudo bash
#   curl -fsSL https://stackpanel.astrixstudio.tech/release/install.sh | sudo bash -s -- --hostname panel.yourdomain.com
set -euo pipefail

REPO="${STACKPANEL_GITHUB_REPO:-ProTechPh/StackPanel}"
VERSION="${STACKPANEL_VERSION:-latest}"

if [ "${EUID:-$(id -u)}" -ne 0 ]; then
  echo "Error: StackPanel installer must be run as root (use: curl -fsSL https://stackpanel.astrixstudio.tech/release/install.sh | sudo bash)" >&2
  exit 1
fi

for cmd in curl tar; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' is not installed." >&2
    exit 1
  fi
done

if [ "$VERSION" = "latest" ]; then
  ARCHIVE_URL="https://github.com/${REPO}/releases/latest/download/stackpanel-latest-node.tar.gz"
else
  VER_CLEAN="${VERSION#v}"
  ARCHIVE_URL="https://github.com/${REPO}/releases/download/v${VER_CLEAN}/stackpanel-v${VER_CLEAN}-node.tar.gz"
fi

TMP_DIR="$(mktemp -d /tmp/stackpanel-install.XXXXXX)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

echo "==> Downloading StackPanel release (${VERSION}) from GitHub..."
if ! curl -fsSL --retry 3 --retry-delay 2 "$ARCHIVE_URL" -o "${TMP_DIR}/stackpanel.tar.gz"; then
  echo "Error: Failed to download release package from:" >&2
  echo "  ${ARCHIVE_URL}" >&2
  echo "Make sure a GitHub Release has been published at https://github.com/${REPO}/releases" >&2
  exit 1
fi

echo "==> Extracting release package..."
tar -xzf "${TMP_DIR}/stackpanel.tar.gz" -C "$TMP_DIR"

RELEASE_DIR="$(find "$TMP_DIR" -maxdepth 2 -type f -name 'install.sh' -exec dirname {} \; | head -n 1)"
if [ -z "$RELEASE_DIR" ] || [ ! -f "${RELEASE_DIR}/install.sh" ]; then
  echo "Error: Extracted archive does not contain install.sh." >&2
  exit 1
fi

echo "==> Running StackPanel installer..."
cd "$RELEASE_DIR"
exec bash ./install.sh "$@"
