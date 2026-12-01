#!/bin/bash
# Runs vitest with a locally-signed node.
#
# Why this exists: on macOS, a node binary shipped with a hardened runtime and a
# Developer ID Team ID cannot dlopen native addons (@rollup/rollup-darwin-arm64,
# esbuild) that are ad-hoc signed. The failure surfaces as ERR_DLOPEN_FAILED with
# "different Team IDs". An ad-hoc signed node (Homebrew) loads them fine.
#
# Override the interpreter with NODE_BIN=/path/to/node.

set -euo pipefail

cd "$(dirname "$0")/.."

pick_node() {
  if [[ -n "${NODE_BIN:-}" && -x "${NODE_BIN}" ]]; then
    echo "${NODE_BIN}"
    return
  fi
  # Prefer nvm node: it is signed with a Developer ID that macOS accepts for
  # ad-hoc native addons, and it has been stable on the full suite. Homebrew
  # node also loads the addons but occasionally loses a tinypool worker.
  # Newest installed nvm version wins; nothing is hardcoded to a version number.
  local nvm_node
  for nvm_node in $(ls -d "${HOME}"/.nvm/versions/node/*/bin/node 2>/dev/null | sort -V -r); do
    if [[ -x "${nvm_node}" ]]; then
      echo "${nvm_node}"
      return
    fi
  done
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node; do
    if [[ -x "${candidate}" ]]; then
      echo "${candidate}"
      return
    fi
  done
  command -v node
}

NODE="$(pick_node)"
echo "[test-local] node: ${NODE} ($("${NODE}" -p 'process.arch'))"

exec "${NODE}" ./node_modules/vitest/vitest.mjs run "$@"
