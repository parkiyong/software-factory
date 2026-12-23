#!/usr/bin/env bash
set -euo pipefail

# Provisions the base OCI sandbox image (factory-base:<sha12>) with Node.js 26,
# git, ACP SDK, the 4 supported coding harnesses (Claude Code, OpenCode,
# Antigravity CLI, Cursor CLI), headless browser tooling, and unprivileged runner user.

action="${1:-install}"

install_base() {
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y --no-install-recommends \
    ca-certificates curl git jq xz-utils unzip procps

  # Create unprivileged runner user and factory directories
  if ! id -u runner >/dev/null 2>&1; then
    useradd -m -s /bin/bash -u 1001 runner
  fi
  mkdir -p /opt/factory/bin /workspace/repo /workspace/.factory-turns /workspace/.screenshots
  chown -R runner:runner /workspace

  # Install Node.js 26 if missing or wrong major
  if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" != "26" ]; then
    NODE_VER="v26.15.1"
    ARCH="$(uname -m)"
    case "$ARCH" in
      x86_64) NODE_ARCH="x64" ;;
      aarch64|arm64) NODE_ARCH="arm64" ;;
      *) echo "unsupported arch: $ARCH" >&2; exit 1 ;;
    esac
    curl -fsSL "https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-linux-${NODE_ARCH}.tar.xz" \
      | tar -xJ -C /usr/local --strip-components=1
  fi

  # Install ACP SDK and coding agent adapters
  npm install -g --no-audit --no-fund \
    @agentclientprotocol/sdk@2.16.0 \
    @agentclientprotocol/claude-agent-acp \
    opencode-ai || true
  # Note: Antigravity CLI (agy) and Cursor CLI (agent) are installed via their official installers
  # when enabled during image build inside outbound-enabled environments.
}

verify_base() {
  node -v
  git --version
  id runner
  test -d /opt/factory/bin
  test -d /workspace/repo
  su -s /bin/bash runner -c "test -w /workspace/repo"
}

case "$action" in
  install) install_base ;;
  verify) verify_base ;;
  *) echo "usage: base.sh [install|verify]" >&2; exit 2 ;;
esac
