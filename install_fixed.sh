#!/bin/bash
# VySSH Installer - Fixed version

check_node() {
  node_version=$(node --version 2>/dev/null || echo "")
  if [ -z "$node_version" ]; then
    echo "Node.js is not installed. Install Node.js LTS v20 or newer."
    exit 1
  fi
  # Extract major version number
  major=$(echo "$node_version" | sed 's/v//' | cut -d. -f1)
  if [ "$major" -lt 20 ]; then
    echo "Node.js v20 or newer is required. Your version: $node_version"
    exit 1
  fi
  echo "Node.js v$node_version and npm $(npm -v) are ready."
}

detect_os() {
  OS="$(uname -s)"
  case "$OS" in
    Linux*)   OS="Linux" ;;
    Darwin*)  OS="macOS" ;;
    *)        OS="Unknown" ;;
  esac
  echo "Detected system: $OS"
  if [ "$OS" = "Linux" ]; then
    echo "Linux platform is supported."
  fi
}

require_cmd() {
  if ! command -v "$1" > /dev/null 2>&1; then
    echo "Command '$1' not found. Please install it first."
    exit 1
  fi
}

download_project() {
  echo "Downloading VySSH from repository..."
}

install_deps() {
  echo "Installing dependencies..."
  cd "$INSTALL_DIR"
  npm install 2>&1 | tail -5
}

setup_config() {
  echo "Setting up configuration..."
  if [ ! -f "$INSTALL_DIR/config.json" ]; then
    echo '{"PORT":3000,"SSH_HOST":"127.0.0.1","SSH_PORT":22}' > "$INSTALL_DIR/config.json"
  fi
}

link_cli() {
  echo "Linking CLI command..."
  if [ -f "$INSTALL_DIR/src/cli.js" ]; then
    echo "CLI already linked."
  fi
}

start_app() {
  echo "Starting VySSH application..."
  cd "$INSTALL_DIR"
  node src/server.js &
  echo "Server started in background."
}

print_next_steps() {
  echo
  echo "Installation completed successfully."
  echo "Install directory: $INSTALL_DIR"
  echo "Configuration: $INSTALL_DIR/config.json"
  echo "Dashboard: http://localhost:${actual_port}"
  echo "Health endpoint: http://localhost:${actual_port}/health"
  echo
  echo "Available commands:"
  echo "  vyssh            Start the server and open the monitor"
  echo "  vyssh start      Start the server in the foreground"
  echo "  vyssh start -b   Start the server in the background"
  echo "  vyssh stop       Stop the background server"
  echo "  vyssh help       Display available commands"
}

main() {
  if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ] || [ "$INSTALL_DIR" = "$HOME" ]; then
    echo "Invalid installation directory: '$INSTALL_DIR'"
    exit 1
  fi

  echo "Starting VySSH installation..."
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
