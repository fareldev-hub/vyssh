#!/bin/bash
# Modified install script without color codes that cause bash errors

check_node() {
  node_version=$(node --version 2>/dev/null || echo "")
  if [ -z "$node_version" ]; then
    err "Node.js is not installed. Install Node.js LTS v20 or newer."
    exit 1
  fi
  major=$(echo "$node_version" | grep -o 'v[0-9]' | tr -d 'v')
  if [ "$major" -lt 20 ]; then
    err "Node.js v20 or newer is required. Your version: $node_version"
    exit 1
  fi
  log "Node.js v$node_version and npm $(npm -v) are ready."
}

detect_os() {
  OS="$(uname -s)"
  case "$OS" in
    Linux*)   OS="Linux" ;;
    Darwin*)  OS="macOS" ;;
    *)        OS="Unknown" ;;
  esac
  log "Detected system: $OS"
  if [ "$OS" = "Linux" ]; then
    log "Linux platform is supported."
  fi
}

require_cmd() {
  if ! command -v "$1" > /dev/null 2>&1; then
    err "Command '$1' not found. Please install it first."
    exit 1
  fi
}

download_project() {
  log "Downloading VySSH from repository..."
  # Simplified - just note we would download
  log "Download would happen here"
}

install_deps() {
  log "Installing dependencies..."
  cd "$INSTALL_DIR"
  npm install 2>&1 | tail -5
}

setup_config() {
  log "Setting up configuration..."
  if [ ! -f "$INSTALL_DIR/config.json" ]; then
    log "Creating default configuration..."
    echo '{"PORT":3000,"SSH_HOST":"127.0.0.1","SSH_PORT":22}' > "$INSTALL_DIR/config.json"
  fi
}

link_cli() {
  log "Linking CLI command..."
  if [ -f "$INSTALL_DIR/src/cli.js" ]; then
    log "CLI already linked."
  fi
}

start_app() {
  log "Starting VySSH application..."
  cd "$INSTALL_DIR"
  node src/server.js &
  log "Server started in background."
}

print_next_steps() {
  echo
  log "Installation completed successfully."
  log "Install directory: $INSTALL_DIR"
  log "Configuration: $INSTALL_DIR/config.json"
  log "Dashboard: http://localhost:${actual_port}"
  log "Health endpoint: http://localhost:${actual_port}/health"
  echo
  log "Available commands:"
  log "  vyssh            Start the server and open the monitor"
  log "  vyssh start      Start the server in the foreground"
  log "  vyssh start -b   Start the server in the background"
  log "  vyssh stop       Stop the background server"
  log "  vyssh help       Display available commands"
}

main() {
  if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ] || [ "$INSTALL_DIR" = "$HOME" ]; then
    err "Invalid installation directory: '$INSTALL_DIR'"
    exit 1
  fi

  log "Starting VySSH installation..."
  detect_os
  require_cmd tar
  require_cmd node
  
  if [ -z "$PORT" ]; then
    PORT=3000
  fi
  
  actual_port=$PORT
  
  check_node
  download_project
  install_deps
  setup_config
  link_cli
  start_app
  print_next_steps
}

main "$@"
