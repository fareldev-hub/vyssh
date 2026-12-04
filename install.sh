#!/usr/bin/env bash

set -euo pipefail

REPO_OWNER="${REPO_OWNER:-fareldev-hub}"
REPO_NAME="${REPO_NAME:-vyssh}"
BRANCH="${BRANCH:-main}"
REPO_URL="${REPO_URL:-https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${BRANCH}.tar.gz}"

APP_NAME="vyssh"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.${APP_NAME}}"
# Persistent runtime data (config.json, app.log, app.pid). Kept separate from
# the project source so it survives updates/uninstalls. Shared by the npm and
# GitHub installs and independent of the package location.
DATA_DIR="${VYSSH_DATA_DIR:-$HOME/.${APP_NAME}-data}"
BIN_DIR="${BIN_DIR:-}"
MIN_NODE_MAJOR=22
RECOMMENDED_NODE_MAJOR=24
PORT="${PORT:-3000}"
SKIP_START="${VYSSH_SKIP_START:-0}"
FORCE="${VYSSH_FORCE:-0}"

STARTED=0

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log()   { printf "%b[INFO]%b  %s\n" "$GREEN" "$NC" "$*"; }
warn()  { printf "%b[WARN]%b  %s\n" "$YELLOW" "$NC" "$*"; }
err()   { printf "%b[ERROR]%b %s\n" "$RED" "$NC" "$*" >&2; }
step()  { printf "%b==>%b %s\n" "$BLUE" "$NC" "$*"; }

have_cmd() {
  command -v "$1" >/dev/null 2>&1
}

require_cmd() {
  if ! have_cmd "$1"; then
    err "Command '$1' not found. Please install it first."
    exit 1
  fi
}

detect_os() {
  case "$(uname -s)" in
    Linux*)     OS=linux ;;
    Darwin*)    OS=macos ;;
    CYGWIN*|MINGW*|MSYS*) OS=windows ;;
    *)          OS=unknown ;;
  esac

  if [ "$OS" = "linux" ] && grep -qi microsoft /proc/version 2>/dev/null; then
    OS=wsl
  fi

  log "Detected system: $OS"

  case "$OS" in
    linux)
      log "Linux platform is supported."
      ;;
    wsl)
      log "WSL detected and supported."
      ;;
    macos)
      warn "macOS is not officially supported or tested."
      warn "For stable results, use Linux or WSL."
      ;;
    windows)
      warn "Native Windows is not supported. Please use WSL (Ubuntu)."
      ;;
    *)
      warn "Unrecognized system. VySSH officially supports Linux and WSL."
      ;;
  esac
}

check_node() {
  if ! have_cmd node; then
    err "Node.js is not installed. Install Node.js LTS v${RECOMMENDED_NODE_MAJOR} or newer."
    err "Example for Debian/Ubuntu:"
    err "  curl -fsSL https://deb.nodesource.com/setup_${RECOMMENDED_NODE_MAJOR}.x | sudo -E bash -"
    err "  sudo apt-get install -y nodejs"
    exit 1
  fi

  local node_version node_major
  node_version=$(node -v | sed 's/^v//')
  node_major=$(echo "$node_version" | cut -d. -f1)

  if ! [[ "$node_major" =~ ^[0-9]+$ ]]; then
    err "Unable to detect the Node.js version ($node_version)."
    exit 1
  fi

  if [ "$node_major" -lt "$MIN_NODE_MAJOR" ] || [ $((node_major % 2)) -ne 0 ]; then
    err "Node.js v$node_version is not supported."
    err "Use an even-numbered Node.js LTS version v${MIN_NODE_MAJOR}+."
    err "Node.js v${RECOMMENDED_NODE_MAJOR} LTS is recommended."
    exit 1
  fi

  if ! have_cmd npm; then
    err "npm was not found. Please install npm first."
    exit 1
  fi

  log "Node.js v$node_version and npm $(npm -v) are ready."
}

download_file() {
  local url="$1"
  local dest="$2"

  if have_cmd curl; then
    curl -fsSL "$url" -o "$dest"
  elif have_cmd wget; then
    wget -qO "$dest" "$url"
  else
    err "curl or wget is required to download VySSH."
    exit 1
  fi
}

download_project() {
  step "Downloading VySSH from $REPO_URL..."

  local backup_config=""

  if [ -d "$INSTALL_DIR" ]; then
    # Legacy in-project config is migrated into the data dir by the CLI on
    # next run; no in-project backup is needed anymore.
    if [ "$FORCE" = "1" ]; then
      warn "The installation directory will be replaced."
    elif [ -t 0 ]; then
      read -rp "Directory $INSTALL_DIR already exists. Reinstall? [y/N] " confirm || confirm=""
      if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
        err "Installation cancelled."
        exit 1
      fi
    else
      warn "Existing installation detected. Updating project files."
    fi
  fi

  local tmp_dir
  tmp_dir=$(mktemp -d)

  download_file "$REPO_URL" "$tmp_dir/repo.tar.gz"
  tar -xzf "$tmp_dir/repo.tar.gz" --strip-components=1 -C "$tmp_dir"
  rm -f "$tmp_dir/repo.tar.gz"

  rm -rf "$INSTALL_DIR"
  mkdir -p "$(dirname "$INSTALL_DIR")"
  mv "$tmp_dir" "$INSTALL_DIR"

  log "Project downloaded to $INSTALL_DIR."
}

install_deps() {
  step "Installing npm dependencies..."

  (
    cd "$INSTALL_DIR"
    npm install --omit=dev --no-audit --no-fund
  )

  log "Dependencies installed successfully."
}

config_port() {
  local fallback="$1"

  if [ -f "$DATA_DIR/config.json" ]; then
    node -e '
      const fs = require("fs");
      try {
        const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const port = Number(cfg.PORT);
        process.stdout.write(String(port >= 1 && port <= 65535 ? port : (process.argv[2] || 3000)));
      } catch (_) {
        process.stdout.write(String(process.argv[2] || 3000));
      }
    ' "$DATA_DIR/config.json" "$fallback" 2>/dev/null || printf '%s' "$fallback"
  else
    printf '%s' "$fallback"
  fi
}

setup_config() {
  step "Setting up SSH configuration..."

  # Config lives in the persistent data dir (~/.vyssh-data), shared by the
  # npm and GitHub installs, so it survives package updates.
  mkdir -p "$DATA_DIR"
  local config_file="$DATA_DIR/config.json"

  # Migrate an older in-project config.json to the data dir if present.
  if [ ! -f "$config_file" ] && [ -f "$INSTALL_DIR/config.json" ]; then
    mv "$INSTALL_DIR/config.json" "$config_file"
    log "Migrated existing config.json to $config_file"
  fi

  if [ -f "$config_file" ]; then
    warn "Configuration file already exists. Keeping the existing configuration."
    chmod 600 "$config_file" 2>/dev/null || true
    return
  fi

  local config_port_value="$PORT"

  if ! [[ "$config_port_value" =~ ^[0-9]+$ ]] || [ "$config_port_value" -lt 1 ] || [ "$config_port_value" -gt 65535 ]; then
    warn "Invalid port specified. Using port 3000."
    config_port_value=3000
  fi

  cat > "$config_file" <<EOF
{
  "PORT": ${config_port_value},
  "SSH_HOST": "127.0.0.1",
  "SSH_PORT": 2222,
  "SSH_USERNAME": "YOUR_TOKEN",
  "SSH_PASSWORD": "",
  "SSH_PRIVATE_KEY_PATH": "",
  "SSH_PRIVATE_KEY": "",
  "SSH_NO_AUTH": true,
  "ADMIN_API_KEY": "",
  "EXPOSED_PORTS": [],
  "NGROK_AUTHTOKEN": "",
  "TUNNELS": []
}
EOF

  chmod 600 "$config_file"

  log "Configuration file created: $config_file"
  warn "Update the SSH credentials in $config_file."
  warn "Set ADMIN_API_KEY to protect sensitive endpoints."
}

link_cli() {
  step "Registering the global command..."

  local cli_src="$INSTALL_DIR/src/cli.js"

  if [ ! -f "$cli_src" ]; then
    err "CLI entry point not found: $cli_src"
    exit 1
  fi

  local bin_dir

  if [ -n "$BIN_DIR" ]; then
    bin_dir="$BIN_DIR"
    mkdir -p "$bin_dir"
  elif [ -w /usr/local/bin ] 2>/dev/null; then
    bin_dir="/usr/local/bin"
  else
    bin_dir="$HOME/.local/bin"
    mkdir -p "$bin_dir"
  fi

  rm -f "$bin_dir/$APP_NAME"

  printf '#!/usr/bin/env bash\nexec node %q "$@"\n' "$cli_src" > "$bin_dir/$APP_NAME"
  chmod +x "$bin_dir/$APP_NAME"

  case ":$PATH:" in
    *":$bin_dir:"*)
      ;;
    *)
      local rc

      case "${SHELL:-}" in
        */zsh) rc="$HOME/.zshrc" ;;
        *)     rc="$HOME/.bashrc" ;;
      esac

      touch "$rc" 2>/dev/null || true

      if ! grep -qF "$bin_dir" "$rc" 2>/dev/null; then
        {
          printf '\n# Added by %s installer\n' "$APP_NAME"
          printf 'export PATH="%s:$PATH"\n' "$bin_dir"
        } >> "$rc"

        warn "PATH updated in $rc."
        warn "Run 'source $rc' or open a new terminal."
      fi
      ;;
  esac

  log "Global command installed: $bin_dir/$APP_NAME"
}

is_interactive() {
  [ -t 0 ] && [ -t 1 ]
}

run_vyssh() {
  (
    cd "$INSTALL_DIR"
    node src/cli.js
  )
}

start_app() {
  STARTED=0

  if [ "$SKIP_START" = "1" ]; then
    warn "Startup skipped because VYSSH_SKIP_START=1."
    return 0
  fi

  if ! is_interactive; then
    warn "Non-interactive session detected. VySSH will not start automatically."
    return 0
  fi

  echo
  read -rp "Start VySSH now and open the monitor? [y/N] " confirm || confirm=""

  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    warn "VySSH will not be started."
    return 0
  fi

  step "Starting VySSH. Press Ctrl+C to close the monitor..."

  local rc=0
  run_vyssh || rc=$?

  if [ "$rc" -eq 0 ]; then
    STARTED=1
    log "Monitor closed. The server is still running in the background."
  else
    warn "The monitor exited with status code $rc."
    warn "Start VySSH again using: vyssh"
  fi
}

print_next_steps() {
  local actual_port
  actual_port=$(config_port "$PORT")

  echo
  step "Installation completed successfully."

  log "Install directory : $INSTALL_DIR"
  log "Data directory    : $DATA_DIR"
  log "Configuration     : $DATA_DIR/config.json"
  log "Dashboard         : http://localhost:${actual_port}"
  log "Health endpoint   : http://localhost:${actual_port}/health"

  echo
  warn "Edit your configuration:"
  warn "  nano $DATA_DIR/config.json"

  echo

  if [ "$STARTED" = "1" ]; then
    warn "The monitor was closed, but the server is still running."
    warn "Restart the server after changing the configuration:"
    warn "  vyssh restart"
  else
    warn "Start VySSH and open the monitor:"
    warn "  vyssh"
    warn "Start VySSH in the background:"
    warn "  vyssh start -b"
  fi

  echo
  log "Available commands:"
  log "  vyssh            Start the server and open the monitor"
  log "  vyssh start      Start the server in the foreground"
  log "  vyssh start -b   Start the server in the background"
  log "  vyssh stop       Stop the background server"
  log "  vyssh help       Display available commands"
}

main() {
  step "Starting VySSH installation..."

  if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ] || [ "$INSTALL_DIR" = "$HOME" ]; then
    err "Invalid installation directory: '$INSTALL_DIR'"
    exit 1
  fi

  detect_os
  require_cmd tar
  check_node
  download_project
  install_deps
  setup_config
  link_cli
  start_app
  print_next_steps
}

main "$@"