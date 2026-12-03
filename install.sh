#!/usr/bin/env bash

set -Eeuo pipefail

APP_NAME="vyssh"
REPO_OWNER="${REPO_OWNER:-fareldev-hub}"
REPO_NAME="${REPO_NAME:-vyssh}"
BRANCH="${BRANCH:-main}"
REPO_URL="${REPO_URL:-https://github.com/${REPO_OWNER}/${REPO_NAME}/archive/refs/heads/${BRANCH}.tar.gz}"

INSTALL_DIR="${INSTALL_DIR:-$HOME/.vyssh}"
BIN_DIR="${BIN_DIR:-}"
PORT="${PORT:-3000}"
MIN_NODE_MAJOR=22
RECOMMENDED_NODE_MAJOR=24
SKIP_START="${VYSSH_SKIP_START:-0}"
FORCE="${VYSSH_FORCE:-0}"

CLI_BIN=""

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

log() {
    printf "%b[INFO]%b %s\n" "$GREEN" "$NC" "$*"
}

warn() {
    printf "%b[WARN]%b %s\n" "$YELLOW" "$NC" "$*"
}

err() {
    printf "%b[ERROR]%b %s\n" "$RED" "$NC" "$*" >&2
}

step() {
    printf "\n%b==>%b %s\n" "$BLUE" "$NC" "$*"
}

have_cmd() {
    command -v "$1" >/dev/null 2>&1
}

require_cmd() {
    if ! have_cmd "$1"; then
        err "Command '$1' tidak ditemukan."
        exit 1
    fi
}

detect_os() {
    case "$(uname -s)" in
        Linux*)
            OS="linux"
            ;;
        Darwin*)
            OS="macos"
            ;;
        CYGWIN*|MINGW*|MSYS*)
            OS="windows"
            ;;
        *)
            OS="unknown"
            ;;
    esac

    if [ "$OS" = "linux" ] && grep -qi microsoft /proc/version 2>/dev/null; then
        OS="wsl"
    fi

    log "Platform: $OS"

    case "$OS" in
        linux|wsl)
            log "Platform didukung."
            ;;
        macos)
            warn "macOS belum diuji secara resmi."
            ;;
        windows)
            err "Windows native tidak didukung. Gunakan WSL."
            exit 1
            ;;
        *)
            err "Platform tidak dikenali. Gunakan Linux atau WSL."
            exit 1
            ;;
    esac
}

check_node() {
    if ! have_cmd node; then
        err "Node.js belum terpasang."
        printf "Install Node.js terlebih dahulu:\n"
        printf "curl -fsSL https://deb.nodesource.com/setup_%s.x | sudo -E bash -\n" "$RECOMMENDED_NODE_MAJOR"
        printf "sudo apt-get install -y nodejs\n"
        exit 1
    fi

    local version
    local major

    version="$(node -v | sed 's/^v//')"
    major="${version%%.*}"

    if ! [[ "$major" =~ ^[0-9]+$ ]]; then
        err "Versi Node.js tidak dapat dikenali."
        exit 1
    fi

    if [ "$major" -lt "$MIN_NODE_MAJOR" ] || [ $((major % 2)) -ne 0 ]; then
        err "Node.js v$version tidak didukung."
        err "Gunakan Node.js LTS v${MIN_NODE_MAJOR} atau lebih baru."
        printf "curl -fsSL https://deb.nodesource.com/setup_%s.x | sudo -E bash -\n" "$RECOMMENDED_NODE_MAJOR"
        printf "sudo apt-get install -y nodejs\n"
        exit 1
    fi

    require_cmd npm

    log "Node.js v$version"
    log "npm $(npm -v)"
}

download_file() {
    local url="$1"
    local destination="$2"

    if have_cmd curl; then
        curl -fsSL "$url" -o "$destination"
    elif have_cmd wget; then
        wget -qO "$destination" "$url"
    else
        err "curl atau wget diperlukan."
        exit 1
    fi
}

download_project() {
    step "Mengunduh VySSH"

    local backup_config=""
    local temp_dir

    if [ -d "$INSTALL_DIR" ]; then
        if [ "$FORCE" != "1" ] && [ -t 0 ] && [ -r /dev/tty ]; then
            local confirm=""
            read -r -p "Direktori sudah ada. Instal ulang? [y/N] " confirm </dev/tty || true

            if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
                err "Instalasi dibatalkan."
                exit 1
            fi
        elif [ "$FORCE" != "1" ]; then
            warn "Direktori sudah ada. File project akan diperbarui."
        fi

        if [ -f "$INSTALL_DIR/config.json" ]; then
            backup_config="$(mktemp)"
            cp "$INSTALL_DIR/config.json" "$backup_config"
        fi
    fi

    temp_dir="$(mktemp -d)"

    download_file "$REPO_URL" "$temp_dir/project.tar.gz"

    tar -xzf "$temp_dir/project.tar.gz" --strip-components=1 -C "$temp_dir"

    rm -f "$temp_dir/project.tar.gz"

    rm -rf "$INSTALL_DIR"
    mkdir -p "$(dirname "$INSTALL_DIR")"
    mv "$temp_dir" "$INSTALL_DIR"

    if [ -n "$backup_config" ] && [ -f "$backup_config" ]; then
        if [ ! -f "$INSTALL_DIR/config.json" ]; then
            cp "$backup_config" "$INSTALL_DIR/config.json"
            chmod 600 "$INSTALL_DIR/config.json"
        fi

        rm -f "$backup_config"
        log "Konfigurasi lama berhasil dipertahankan."
    fi

    log "Project berhasil diunduh."
}

install_dependencies() {
    step "Menginstal dependencies"

    (
        cd "$INSTALL_DIR"
        npm install --omit=dev --no-audit --no-fund
    )

    log "Dependencies berhasil diinstal."
}

setup_config() {
    step "Menyiapkan konfigurasi"

    local config_file="$INSTALL_DIR/config.json"
    local config_port="$PORT"

    if [ -f "$config_file" ]; then
        chmod 600 "$config_file" 2>/dev/null || true
        log "Konfigurasi sebelumnya dipertahankan."
        return
    fi

    if ! [[ "$config_port" =~ ^[0-9]+$ ]] || [ "$config_port" -lt 1 ] || [ "$config_port" -gt 65535 ]; then
        config_port=3000
    fi

    cat > "$config_file" <<EOF
{
  "PORT": ${config_port},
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

    log "Konfigurasi berhasil dibuat."
}

register_command() {
    step "Mendaftarkan command vyssh"

    local cli_source="$INSTALL_DIR/src/cli.js"

    if [ ! -f "$cli_source" ]; then
        err "File CLI tidak ditemukan: $cli_source"
        exit 1
    fi

    chmod +x "$cli_source"

    if [ -n "$BIN_DIR" ]; then
        mkdir -p "$BIN_DIR"
    elif [ -w /usr/local/bin ] 2>/dev/null; then
        BIN_DIR="/usr/local/bin"
    else
        BIN_DIR="$HOME/.local/bin"
        mkdir -p "$BIN_DIR"
    fi

    CLI_BIN="$BIN_DIR/$APP_NAME"

    ln -sf "$cli_source" "$CLI_BIN"

    export PATH="$BIN_DIR:$PATH"

    case ":$PATH:" in
        *":$BIN_DIR:"*)
            ;;
        *)
            export PATH="$BIN_DIR:$PATH"
            ;;
    esac

    local shell_config=""

    case "${SHELL:-}" in
        */zsh)
            shell_config="$HOME/.zshrc"
            ;;
        *)
            shell_config="$HOME/.bashrc"
            ;;
    esac

    if [ -n "$BIN_DIR" ] && ! grep -qF "$BIN_DIR" "$shell_config" 2>/dev/null; then
        {
            printf '\nexport PATH="%s:$PATH"\n' "$BIN_DIR"
        } >> "$shell_config"
    fi

    log "Command vyssh berhasil didaftarkan."
}

get_config_port() {
    local fallback="$PORT"

    if [ -f "$INSTALL_DIR/config.json" ]; then
        node -e '
            const fs = require("fs");
            try {
                const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
                const port = Number(config.PORT);
                process.stdout.write(String(port >= 1 && port <= 65535 ? port : process.argv[2]));
            } catch {
                process.stdout.write(process.argv[2]);
            }
        ' "$INSTALL_DIR/config.json" "$fallback" 2>/dev/null || printf '%s' "$fallback"
    else
        printf '%s' "$fallback"
    fi
}

print_summary() {
    local actual_port
    actual_port="$(get_config_port)"

    printf "\n"
    printf "%b========================================%b\n" "$GREEN" "$NC"
    printf "%b       VYSSH INSTALLATION COMPLETE      %b\n" "$GREEN" "$NC"
    printf "%b========================================%b\n" "$GREEN" "$NC"

    printf "\n"
    log "Install directory : $INSTALL_DIR"
    log "Config file       : $INSTALL_DIR/config.json"
    log "Dashboard         : http://localhost:$actual_port"
    log "Health endpoint   : http://localhost:$actual_port/health"
    log "Command           : vyssh"

    printf "\n"
    warn "Pastikan konfigurasi SSH sudah disesuaikan:"
    printf "nano %s/config.json\n" "$INSTALL_DIR"
    printf "\n"
}

run_vyssh() {
    if [ -n "$CLI_BIN" ] && [ -x "$CLI_BIN" ]; then
        "$CLI_BIN"
    elif have_cmd vyssh; then
        vyssh
    else
        err "Command vyssh tidak ditemukan."
        err "Buka terminal baru lalu jalankan: vyssh"
        return 1
    fi
}

confirm_run() {
    if [ "$SKIP_START" = "1" ]; then
        warn "Menjalankan VySSH dilewati."
        return 0
    fi

    if [ ! -r /dev/tty ] || [ ! -t 1 ]; then
        warn "Terminal interaktif tidak tersedia."
        log "Jalankan VySSH secara manual dengan command: vyssh"
        return 0
    fi

    local answer=""

    printf "\n"
    read -r -p "Instalasi selesai. Jalankan VySSH sekarang? [y/N] " answer </dev/tty || true

    if [[ "$answer" =~ ^[Yy]$ ]]; then
        printf "\n"
        step "Menjalankan vyssh"
        run_vyssh
    else
        log "VySSH berhasil diinstal."
        log "Jalankan kapan saja dengan command: vyssh"
    fi
}

main() {
    step "Memulai instalasi VySSH"

    if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ] || [ "$INSTALL_DIR" = "$HOME" ]; then
        err "INSTALL_DIR tidak valid."
        exit 1
    fi

    detect_os
    require_cmd tar
    check_node
    download_project
    install_dependencies
    setup_config
    register_command
    print_summary
    confirm_run
}

main "$@"