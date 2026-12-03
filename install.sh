#!/usr/bin/env bash
#
# VySSH installer
#
# Cara pakai:
#   curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
#
# Variabel opsional:
#   INSTALL_DIR=/path/instalasi      lokasi instalasi (default: ~/.vyssh)
#   BIN_DIR=/path/bin                lokasi symlink perintah vyssh
#   PORT=3000                        port dashboard
#   BRANCH=main                      branch GitHub yang diunduh
#   REPO_URL=https://...tar.gz       override URL tarball
#   VYSSH_SKIP_START=1               hanya install, jangan jalankan server
#   VYSSH_FORCE=1                    paksa install ulang tanpa konfirmasi
#
# Kebutuhan: Node.js LTS >= 22 (disarankan v24 LTS), npm, tar, curl/wget.
# Platform : Linux (termasuk WSL). Windows native belum didukung.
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
    err "Perintah '$1' tidak ditemukan. Silakan install terlebih dahulu."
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

  log "Sistem terdeteksi: $OS"

  case "$OS" in
    linux)
      log "Platform Linux didukung."
      ;;
    wsl)
      log "WSL terdeteksi dan didukung."
      ;;
    macos)
      warn "macOS belum resmi didukung/diuji. Installer mungkin berjalan,"
      warn "tetapi untuk hasil stabil gunakan Linux (VPS) atau WSL."
      ;;
    windows)
      warn "Windows native BELUM didukung. Gunakan WSL (Ubuntu) agar installer berjalan normal."
      ;;
    *)
      warn "Sistem tidak dikenali. VySSH hanya resmi mendukung Linux (dan WSL)."
      ;;
  esac
}

check_node() {
  if ! have_cmd node; then
    err "Node.js tidak terinstall. Install Node.js LTS (disarankan v${RECOMMENDED_NODE_MAJOR} atau lebih baru) lalu jalankan ulang."
    err "Contoh Debian/Ubuntu:"
    err "  curl -fsSL https://deb.nodesource.com/setup_${RECOMMENDED_NODE_MAJOR}.x | sudo -E bash -"
    err "  sudo apt-get install -y nodejs"
    exit 1
  fi

  local node_version node_major
  node_version=$(node -v | sed 's/^v//')
  node_major=$(echo "$node_version" | cut -d. -f1)

  if ! [[ "$node_major" =~ ^[0-9]+$ ]]; then
    err "Tidak bisa mendeteksi versi Node.js ($node_version)."
    exit 1
  fi

  # Hanya terima LTS (major genap) >= MIN_NODE_MAJOR.
  # Rilis ganjil seperti v23/v25 sudah EOL dan tidak menerima patch keamanan.
  if [ "$node_major" -lt "$MIN_NODE_MAJOR" ] || [ $((node_major % 2)) -ne 0 ]; then
    err "Node.js v$node_version tidak didukung."
    err "Gunakan Node.js LTS genap v${MIN_NODE_MAJOR}+ (disarankan v${RECOMMENDED_NODE_MAJOR} LTS)."
    err "Contoh Debian/Ubuntu:"
    err "  curl -fsSL https://deb.nodesource.com/setup_${RECOMMENDED_NODE_MAJOR}.x | sudo -E bash -"
    err "  sudo apt-get install -y nodejs"
    exit 1
  fi

  if ! have_cmd npm; then
    err "npm tidak ditemukan. Install npm terlebih dahulu."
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
    err "curl atau wget diperlukan untuk mengunduh proyek."
    exit 1
  fi
}

download_project() {
  step "Mengunduh proyek dari $REPO_URL ..."

  local backup_config=""
  if [ -d "$INSTALL_DIR" ]; then
    if [ -f "$INSTALL_DIR/config.json" ]; then
      backup_config=$(mktemp)
      cp "$INSTALL_DIR/config.json" "$backup_config"
      log "Config lama diamankan sementara."
    fi

    if [ "$FORCE" = "1" ]; then
      warn "Direktori $INSTALL_DIR akan diganti (VYSSH_FORCE=1)."
    elif [ -t 0 ]; then
      read -rp "Direktori $INSTALL_DIR sudah ada. Hapus dan install ulang? [y/N] " confirm || confirm=""
      if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
        err "Instalasi dibatalkan."
        exit 1
      fi
    else
      warn "Direktori $INSTALL_DIR sudah ada. Memperbarui file project (config dipertahankan)."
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
      warn "config.json sudah ada, tidak ditimpa."
    else
      cp "$backup_config" "$INSTALL_DIR/config.json"
      chmod 600 "$INSTALL_DIR/config.json"
      log "Config lama dipulihkan."
    fi
    rm -f "$backup_config"
  fi

  log "Proyek diunduh ke $INSTALL_DIR"
}

install_deps() {
  step "Install dependensi npm ..."
  (
    cd "$INSTALL_DIR"
    npm install --omit=dev --no-audit --no-fund
  )
  log "Dependensi terinstall."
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
  step "Menyiapkan konfigurasi SSH (config.json) ..."

  local config_file="$INSTALL_DIR/config.json"
  if [ -f "$config_file" ]; then
    warn "File config.json sudah ada, tidak ditimpa."
    chmod 600 "$config_file" 2>/dev/null || true
    return
  fi

  local config_port_value="$PORT"
  if ! [[ "$config_port_value" =~ ^[0-9]+$ ]] || [ "$config_port_value" -lt 1 ] || [ "$config_port_value" -gt 65535 ]; then
    warn "PORT tidak valid, memakai 3000."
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
  log "File config.json dibuat di $config_file"
  warn "Edit file tersebut sesuai kredensial SSH Anda."
  warn "Isi ADMIN_API_KEY untuk mengaktifkan autentikasi endpoint sensitif."
}

link_cli() {
  step "Mendaftarkan perintah global: $APP_NAME ..."

  local cli_src="$INSTALL_DIR/src/cli.js"
  if [ ! -f "$cli_src" ]; then
    warn "CLI tidak ditemukan di $cli_src, melewatkan pendaftaran perintah."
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
        warn "PATH ditambahkan ke $rc."
        warn "Jalankan 'source $rc' atau buka terminal baru."
      else
        warn "$bin_dir belum ada di PATH. Tambahkan manual:"
        warn "  export PATH=\"$bin_dir:\$PATH\""
      fi
      ;;
  esac

  if have_cmd "$APP_NAME"; then
    log "Perintah '$APP_NAME' siap dipakai: $(command -v "$APP_NAME")"
  else
    log "Perintah '$APP_NAME' terpasang di $bin_dir/$APP_NAME"
    warn "Buka terminal baru atau jalankan 'source ~/.bashrc' agar perintah dikenali."
  fi
}

start_app() {
  if [ "$SKIP_START" = "1" ]; then
    warn "Start otomatis dilewati (VYSSH_SKIP_START=1)."
    return
  fi

  step "Menjalankan server $APP_NAME di latar belakang ..."
  if (cd "$INSTALL_DIR" && node src/cli.js start -b); then
    log "Server berjalan di latar belakang."
  else
    warn "Gagal menjalankan server otomatis."
    warn "Jalankan manual: cd $INSTALL_DIR && node src/cli.js start -b"
  fi
}

print_next_steps() {
  local actual_port
  actual_port=$(config_port "$PORT")

  echo
  step "Instalasi selesai"
  log "Lokasi instalasi : $INSTALL_DIR"
  log "File config      : $INSTALL_DIR/config.json"
  log "Dashboard        : http://localhost:${actual_port}"
  log "Health endpoint  : http://localhost:${actual_port}/health"
  echo
  warn "Edit config.json sesuai kredensial SSH Anda:"
  warn "  nano $INSTALL_DIR/config.json"
  echo
  if [ "$SKIP_START" = "1" ]; then
    warn "Setelah edit config, jalankan server:"
    warn "  vyssh start -b"
  else
    warn "Setelah edit config, restart server agar perubahan dipakai:"
    warn "  vyssh stop && vyssh start -b"
  fi
  echo
  log "Perintah CLI:"
  log "  vyssh            # menu interaktif"
  log "  vyssh start      # jalankan di foreground"
  log "  vyssh start -b   # jalankan di background"
  log "  vyssh stop       # hentikan server background"
  log "  vyssh help       # daftar perintah"
}

main() {
  step "Memulai instalasi VySSH ..."

  if [ -z "$INSTALL_DIR" ] || [ "$INSTALL_DIR" = "/" ] || [ "$INSTALL_DIR" = "$HOME" ]; then
    err "INSTALL_DIR tidak valid: '$INSTALL_DIR'"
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
