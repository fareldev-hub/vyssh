#!/usr/bin/env bash
#
# VySSH installer
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
#
# Optional variables:
#   INSTALL_DIR=/path/to/install      install location (default: ~/.vyssh)
#   BIN_DIR=/path/bin                location of the vyssh command symlink
#   PORT=3000                        dashboard port
#   BRANCH=main                      GitHub branch to download
#   REPO_URL=https://...tar.gz       override the tarball URL
#   VYSSH_SKIP_START=1               install only, never ask to start the server
#   VYSSH_FORCE=1                    force reinstall without confirmation
#
# By default the installer asks "Start VySSH now and open the monitor? [y/N]"
# before launching anything. Answer Y to run `vyssh` in the foreground (server
# + fullscreen monitor), N to install without starting.
#
# Requirements: Node.js LTS >= 22 (v24 LTS recommended), npm, tar, curl/wget.
# Platform : Linux (including WSL). Native Windows is not yet supported.
#
set -euo pipefail

REPO_OWNER="${REPO_OWNER:-fareldev-hub}"
REPO_NAME="${REPO_NAME:-vyssh}"
BRANCH="${BRANCH:-main}"
REPO_URL="${REPO_URL:-https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${BRANCH}.tar.gz}"

APP_NAME="vyssh"
INSTALL_DIR="${INSTALL_DIR:-$HOME/.${APP_NAME}}"
BIN_DIR="${BIN_DIR:-}"
MIN_NODE_MAJOR=22
RECOMMENDED_NODE_MAJOR=24
PORT="${PORT:-3000}"
SKIP_START="${VYSSH_SKIP_START:-0}"
FORCE="${VYSSH_FORCE:-0}"

# Absolute path of the registered `vyssh` command (set by link_cli).
CLI_BIN=""
# 1 when the user agreed to start and the monitor already ran.
STARTED=0

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log()   { printf "%b[INFO]%b  %s\n" "$GREEN" "$NC" "$*"; }
warn()  { printf "%b[WARN]%b  %s\n" "$YELLOW" "$NC" "$*"; }
err()   { printf "%b[ERR] %b  %s\n" "$RED" "$NC" "$*" >&2; }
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
      warn "macOS is not yet officially supported/tested. The installer may run,"
      warn "but for stable results use Linux (VPS) or WSL."
      ;;
    windows)
      warn "Native Windows is NOT yet supported. Use WSL (Ubuntu) so the installer works normally."
      ;;
    *)
      warn "Unrecognized system. VySSH only officially supports Linux (and WSL)."
      ;;
  esac
}

check_node() {
  if ! have_cmd node; then
    err "Node.js is not installed. Install Node.js LTS (v${RECOMMENDED_NODE_MAJOR} or newer recommended) then run the installer again."
    err "Example for Debian/Ubuntu:"
    err "  curl -fsSL https://deb.nodesource.com/setup_${RECOMMENDED_NODE_MAJOR}.x | sudo -E bash -"
    err "  sudo apt-get install -y nodejs"
    exit 1
  fi

  local node_version node_major
  node_version=$(node -v | sed 's/^v//')
  node_major=$(echo "$node_version" | cut -d. -f1)

  if ! [[ "$node_major" =~ ^[0-9]+$ ]]; then
    err "Could not detect the Node.js version ($node_version)."
    exit 1
  fi

  # Only accept LTS (even major) >= MIN_NODE_MAJOR.
  # Odd releases like v23/v25 are already EOL and no longer receive security patches.
  if [ "$node_major" -lt "$MIN_NODE_MAJOR" ] || [ $((node_major % 2)) -ne 0 ]; then
    err "Node.js v$node_version is not supported."
    err "Use an even-numbered Node.js LTS v${MIN_NODE_MAJOR}+ (v${RECOMMENDED_NODE_MAJOR} LTS recommended)."
    err "Example for Debian/Ubuntu:"
    err "  curl -fsSL https://deb.nodesource.com/setup_${RECOMMENDED_NODE_MAJOR}.x | sudo -E bash -"
    err "  sudo apt-get install -y nodejs"
    exit 1
  fi

  if ! have_cmd npm; then
    err "npm not found. Install npm first."
    exit 1
  fi

  log "Node.js v$node_version & npm $(npm -v) OK"
}

download_file() {
  local url="$1"
  local dest="$2"

  if have_cmd curl; then
    curl -fsSL "$url" -o "$dest"
  elif have_cmd wget; then
    wget -qO "$dest" "$url"
  else
    err "curl or wget is required to download the project."
    exit 1
  fi
}

download_project() {
  step "Downloading the project from $REPO_URL ..."

  local backup_config=""
  if [ -d "$INSTALL_DIR" ]; then
    if [ -f "$INSTALL_DIR/config.json" ]; then
      backup_config=$(mktemp)
      cp "$INSTALL_DIR/config.json" "$backup_config"
      log "Old config backed up temporarily."
    fi

    if [ "$FORCE" = "1" ]; then
      warn "Directory $INSTALL_DIR will be replaced (VYSSH_FORCE=1)."
    elif [ -t 0 ]; then
      read -rp "Directory $INSTALL_DIR already exists. Delete and reinstall? [y/N] " confirm || confirm=""
      if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
        err "Installation cancelled."
        exit 1
      fi
    else
      warn "Directory $INSTALL_DIR already exists. Updating project files (config is preserved)."
    fi
  fi

  local tmp_dir
  tmp_dir=$(mktemp -d)
  download_file "$REPO_URL" "$tmp_dir/repo.tar.gz"
  tar -xzf "$tmp_dir/repo.tar.gz" --strip-components=1 -C "$tmp_dir"
  rm -f "$tmp_dir/repo.tar.gz"

  rm -rf "$INSTALL_DIR"
  mv "$tmp_dir" "$INSTALL_DIR"

  if [ -n "$backup_config" ] && [ -f "$backup_config" ]; then
    if [ -f "$INSTALL_DIR/config.json" ]; then
      warn "config.json already exists, not overwritten."
    else
      cp "$backup_config" "$INSTALL_DIR/config.json"
      chmod 600 "$INSTALL_DIR/config.json"
      log "Old config restored."
    fi
    rm -f "$backup_config"
  fi

  log "Project downloaded to $INSTALL_DIR"
}

install_deps() {
  step "Installing npm dependencies ..."
  (
    cd "$INSTALL_DIR"
    npm install --omit=dev --no-audit --no-fund
  )
  log "Dependencies installed."
}

config_port() {
  local fallback="$1"
  if [ -f "$INSTALL_DIR/config.json" ]; then
    node -e '
      const fs = require("fs");
      try {
        const cfg = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
        const port = Number(cfg.PORT);
        process.stdout.write(String(port >= 1 && port <= 65535 ? port : (process.argv[2] || 3000)));
      } catch (_) {
        process.stdout.write(String(process.argv[2] || 3000));
      }
    ' "$INSTALL_DIR/config.json" "$fallback" 2>/dev/null || printf '%s' "$fallback"
  else
    printf '%s' "$fallback"
  fi
}

setup_config() {
  step "Setting up SSH configuration (config.json) ..."

  local config_file="$INSTALL_DIR/config.json"
  if [ -f "$config_file" ]; then
    warn "config.json file already exists, not overwritten."
    chmod 600 "$config_file" 2>/dev/null || true
    return
  fi

  local config_port_value="$PORT"
  if ! [[ "$config_port_value" =~ ^[0-9]+$ ]] || [ "$config_port_value" -lt 1 ] || [ "$config_port_value" -gt 65535 ]; then
    warn "Invalid PORT, using 3000."
    config_port_value=3000
  fi

  cat > "$config_file" <<EOF
{
  "PORT": ${config_port_value},
  "SSH_HOST": "ssh.instabox.sh",
  "SSH_PORT": 2222,
  "SSH_USERNAME": "TOKEN_ANDA",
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
  log "config.json file created at $config_file"
  warn "Edit that file to match your SSH credentials."
  warn "Fill in ADMIN_API_KEY to enable authentication for sensitive endpoints."
}

link_cli() {
  step "Registering global command: $APP_NAME ..."

  local cli_src="$INSTALL_DIR/src/cli.js"
  if [ ! -f "$cli_src" ]; then
    warn "CLI not found at $cli_src, skipping command registration."
    return
  fi
  chmod +x "$cli_src"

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

  ln -sf "$cli_src" "$bin_dir/$APP_NAME"
  CLI_BIN="$bin_dir/$APP_NAME"

  case ":$PATH:" in
    *":$bin_dir:"*) ;;
    *)
      local rc=""
      case "${SHELL:-}" in
        */zsh) rc="$HOME/.zshrc" ;;
        *)     rc="$HOME/.bashrc" ;;
      esac
      [ -n "$rc" ] || rc="$HOME/.profile"
      touch "$rc" 2>/dev/null || true

      if [ -f "$rc" ] && ! grep -qF "$bin_dir" "$rc"; then
        {
          printf '\n# Added by %s installer\n' "$APP_NAME"
          printf 'export PATH="%s:$PATH"\n' "$bin_dir"
        } >> "$rc"
        warn "PATH added to $rc."
        warn "Run 'source $rc' or open a new terminal."
      else
        warn "$bin_dir is not yet in PATH. Add it manually:"
        warn "  export PATH=\"$bin_dir:\$PATH\""
      fi
      ;;
  esac

  if have_cmd "$APP_NAME"; then
    log "Command '$APP_NAME' ready to use: $(command -v "$APP_NAME")"
  else
    log "Command '$APP_NAME' installed at $bin_dir/$APP_NAME"
    warn "Open a new terminal or run 'source ~/.bashrc' so the command is recognized."
  fi
}

# The fullscreen monitor needs an interactive terminal, and a piped install
# (curl ... | bash) has no terminal to answer the question either.
is_interactive() {
  [ -t 0 ] && [ -t 1 ]
}

# Run the `vyssh` command in the foreground so the fullscreen monitor opens.
# Prefers the registered command, falls back to node for safety.
run_vyssh() {
  vyssh
}

start_app() {
  STARTED=0

  if [ "$SKIP_START" = "1" ]; then
    warn "Start skipped (VYSSH_SKIP_START=1)."
    return 0
  fi

  if ! is_interactive; then
    warn "Non-interactive session, the server was not started."
    return 0
  fi

  echo
  read -rp "Start VySSH now and open the monitor? [y/N] " confirm || confirm=""
  if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
    warn "Not starting the server."
    return 0
  fi

  step "Starting $APP_NAME (press Ctrl+C to close the monitor) ..."
  local rc=0
  run_vyssh || rc=$?

  if [ "$rc" -eq 0 ]; then
    STARTED=1
    log "Monitor closed. The server keeps running in the background."
  else
    warn "The monitor exited with a non-zero status ($rc)."
    warn "Start it again with: $APP_NAME"
  fi
}

print_next_steps() {
  local actual_port
  actual_port=$(config_port "$PORT")

  echo
  step "Installation complete"
  log "Install location : $INSTALL_DIR"
  log "Config file      : $INSTALL_DIR/config.json"
  log "Dashboard        : http://localhost:${actual_port}"
  log "Health endpoint  : http://localhost:${actual_port}/health"
  echo
  warn "Edit config.json to match your SSH credentials:"
  warn "  nano $INSTALL_DIR/config.json"
  echo

  if [ "$STARTED" = "1" ]; then
    warn "The monitor was closed, but the server is still running in the background."
    warn "After editing the config, restart the server for the changes to take effect:"
    warn "  vyssh restart"
  else
    warn "After editing the config, start the server and open the monitor:"
    warn "  vyssh"
    warn "Or start it in the background without the monitor:"
    warn "  vyssh start -b"
  fi

  echo
  log "CLI commands:"
  log "  vyssh            # start the server and open the monitor"
  log "  vyssh start      # run in the foreground"
  log "  vyssh start -b   # run in the background"
  log "  vyssh stop       # stop the background server"
  log "  vyssh help       # list commands"
}

main() {
  step "Starting VySSH installation ..."

  if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ] || [ "$INSTALL_DIR" = "$HOME" ]; then
    err "Invalid INSTALL_DIR: '$INSTALL_DIR'"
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
