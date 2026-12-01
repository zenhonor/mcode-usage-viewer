#!/usr/bin/env bash
# Install or update the mcode-usage-viewer plugin for MiniMax Code desktop.
#
#   curl -fsSL https://raw.githubusercontent.com/zenhonor/mcode-usage-viewer/main/install.sh | bash
#   ./install.sh                       # from a checkout, uses ./plugin
#   ./install.sh --dest /tmp/plugins   # custom target
set -euo pipefail

PLUGIN_ID="mcode-usage-viewer"
REPO_URL="https://github.com/zenhonor/mcode-usage-viewer.git"
BRANCH="main"
SOURCE=""
DEST="${HOME}/.minimax/plugins/${PLUGIN_ID}"
TEMP_DIR=""

usage() {
  cat <<'EOF'
Usage: install.sh [options]

  --source <dir>   plugin package root (default: ./plugin of this checkout,
                   otherwise a shallow clone of the repository)
  --dest <dir>     install target (default: ~/.minimax/plugins/mcode-usage-viewer)
  --branch <name>  branch to clone (default: main)
  --repo <url>     repository to clone
  -h, --help       show this help
EOF
}

cleanup() {
  if [ -n "$TEMP_DIR" ]; then
    rm -rf "$TEMP_DIR"
  fi
}
trap cleanup EXIT

while [ $# -gt 0 ]; do
  case "$1" in
    --source) SOURCE="${2:-}"; shift 2 ;;
    --dest) DEST="${2:-}"; shift 2 ;;
    --branch) BRANCH="${2:-}"; shift 2 ;;
    --repo) REPO_URL="${2:-}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

is_plugin_root() {
  [ -f "$1/.minimax-plugin/plugin.json" ]
}

# Resolve the package directory: explicit --source, the checkout this script
# lives in, or a shallow clone of the repository.
if [ -n "$SOURCE" ]; then
  if ! is_plugin_root "$SOURCE"; then
    echo "error: $SOURCE is not a plugin package root (.minimax-plugin/plugin.json missing)" >&2
    exit 1
  fi
  SOURCE="$(cd "$SOURCE" && pwd)"
else
  script_dir=""
  if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
    script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
  fi
  if [ -n "$script_dir" ] && is_plugin_root "$script_dir/plugin"; then
    SOURCE="$script_dir/plugin"
  else
    if ! command -v git >/dev/null 2>&1; then
      echo "error: git is required to clone the repository; download the archive instead" >&2
      exit 1
    fi
    TEMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/mcode-usage-viewer.XXXXXX")"
    echo "→ cloning $REPO_URL ($BRANCH)"
    if ! git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$TEMP_DIR/repo" >/dev/null 2>&1; then
      echo "error: git clone failed; check git and network access to GitHub" >&2
      exit 1
    fi
    SOURCE="$TEMP_DIR/repo/plugin"
    if ! is_plugin_root "$SOURCE"; then
      echo "error: the clone has no plugin/ package" >&2
      exit 1
    fi
  fi
fi

echo "→ source:      $SOURCE"
echo "→ destination: $DEST"

installed=0
while IFS= read -r -d '' file; do
  rel="${file#"$SOURCE"/}"
  case "$rel" in
    .minimax-plugin/types/*) continue ;;
    # never carry a marker from the source tree; this install writes its own
    .minimax-plugin/install.json) continue ;;
  esac
  mkdir -p "$DEST/$(dirname "$rel")"
  cp -f "$file" "$DEST/$rel"
  installed=$((installed + 1))
done < <(find "$SOURCE" -type f -print0)

if [ ! -f "$DEST/.minimax-plugin/plugin.json" ]; then
  echo "error: install incomplete, $DEST/.minimax-plugin/plugin.json is missing" >&2
  exit 1
fi

# Marker for the in-app updater: this copy was placed by the install script,
# so updates are allowed to replace it. UTF-8 without BOM.
mkdir -p "$DEST/.minimax-plugin"
printf '{"schemaVersion":1,"installedAt":"%s","source":"install.sh"}\n' \
  "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DEST/.minimax-plugin/install.json"

node_state="not found (Node.js >= 22.5 is required)"
if command -v node >/dev/null 2>&1; then
  node_version="$(node --version 2>/dev/null || echo unknown)"
  node_state="$node_version"
  version_digits="${node_version#v}"
  major="${version_digits%%.*}"
  rest="${version_digits#*.}"
  minor="${rest%%.*}"
  case "$major" in
    ''|*[!0-9]*) ;;
    *)
      if [ "$major" -lt 22 ] || { [ "$major" -eq 22 ] && [ "${minor:-0}" -lt 5 ]; }; then
        node_state="$node_version  (too old, upgrade to >= 22.5)"
      fi
      ;;
  esac
fi

echo "→ files:       $installed"
echo "→ node:        $node_state"
echo
echo "Done. Reopen a local session in MiniMax Code to see the status band."
echo "If the plugin does not show up, restart the desktop app."
