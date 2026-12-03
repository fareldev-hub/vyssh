# VySSH

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20WSL-blue?logo=linux&logoColor=white)](#platform)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

VySSH adalah dashboard SSH berbasis web + CLI yang menjaga koneksi SSH tetap online. Cocok untuk VPS, server remote, atau layanan SSH yang memakai token sebagai username.

Satu perintah untuk install:

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

Setelah itu jalankan:

```bash
vyssh
```

---

## Fitur

- **SSH auto-connect, auto-reconnect, dan keepalive** — koneksi dipulihkan otomatis saat terputus.
- **Dashboard web** dengan tab Status, Terminal, Desktop (VNC), Files, Ports, dan Settings.
- **Terminal web persisten** — sesi shell disimpan di server; reload halaman atau koneksi terputus sebentar tidak menghilangkan sesi. Riwayat (scrollback) diputar ulang otomatis.
- **File manager SFTP** — list, upload, download, buat folder, rename, hapus, edit, dan simpan file remote.
- **Manajemen port remote** — lihat port/proses via `ss`/`netstat`, lalu buat link publik dengan Ngrok lewat fitur **Add Port**.
- **Tunnel Ngrok untuk dashboard lokal** — expose dashboard VySSH dengan Basic Auth.
- **Desktop remote (VNC)** — buka koneksi VNC melalui tunnel SSH.
- **CLI TUI `vyssh`** — menu interaktif, monitor resource real-time, dan perintah non-interaktif.
- **Keamanan dasar** — API key opsional, rate limit, security headers, validasi input, dan permission `600` untuk `config.json`.

---

## Kebutuhan

- **Node.js LTS 22 atau lebih baru** dan npm — disarankan **Node.js 24 LTS**
- `curl` atau `wget`
- `tar`
- **Linux** (termasuk WSL) — platform resmi yang didukung
- Server SSH tujuan yang bisa diakses dari mesin ini

> Versi Node.js lama seperti **v16, v18, dan v20 sudah EOL** dan tidak lagi menerima patch keamanan. Installer menolak Node.js di bawah v22 dan rilis ganjil yang sudah EOL (mis. v23/v25). Gunakan selalu rilis **LTS genap** (v22, v24, v26, ...).

### Platform

| Platform | Status |
| --- | --- |
| **Linux** (VPS, server, container) | ✅ Didukung |
| **WSL** (Ubuntu/Debian di Windows) | ✅ Didukung |
| **macOS** | ⚠️ Belum resmi diuji — mungkin berjalan, tidak dijamin |
| **Windows native** (CMD/PowerShell/Git Bash) | ❌ Belum didukung — gunakan WSL |

Installer memakai `symlink`, permission `600`, dan sinyal proses khas Linux. Karena itu Windows native belum didukung penuh. Di Windows, install WSL lalu jalankan semua perintah dari terminal Ubuntu:

```powershell
wsl --install -d Ubuntu
```

Setelah Ubuntu terpasang, buka terminal WSL dan lanjut ke bagian instalasi di bawah.

Cek versi Node:

```bash
node -v
npm -v
```

Jika Node belum ada di Debian/Ubuntu, install Node.js 24 LTS:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
```

---

## Instalasi cepat via curl

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

Installer akan:

1. Memeriksa Node.js, npm, dan `tar`.
2. Mengunduh source dari repository GitHub.
3. Menjalankan `npm install`.
4. Membuat `~/.vyssh/config.json` dengan permission `600`.
5. Mendaftarkan perintah global `vyssh` ke `/usr/local/bin` atau `~/.local/bin`.
6. Menjalankan server di latar belakang.

Lokasi default:

| Item | Lokasi |
| --- | --- |
| Instalasi | `~/.vyssh` |
| Config | `~/.vyssh/config.json` |
| Log server | `~/.vyssh/app.log` |
| PID server | `~/.vyssh/app.pid` |
| Dashboard | `http://localhost:3000` |

> Ingin membaca script dulu sebelum menjalankan? Unduh lalu periksa isinya:
>
> ```bash
> curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh -o install.sh
> less install.sh
> bash install.sh
> ```

### Setelah instalasi

Edit konfigurasi SSH:

```bash
nano ~/.vyssh/config.json
```

Lalu restart server agar konfigurasi baru dipakai:

```bash
vyssh stop && vyssh start -b
```

Buka dashboard:

```text
http://localhost:3000
```

Jika muncul `vyssh: command not found`, muat ulang shell:

```bash
source ~/.bashrc
# atau
source ~/.zshrc
```

Atau tambahkan PATH secara manual:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

### Opsi installer

Semua opsi bisa diberikan lewat environment variable:

```bash
INSTALL_DIR="$HOME/vyssh" PORT=8080 VYSSH_SKIP_START=1 \
  bash install.sh
```

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `INSTALL_DIR` | `~/.vyssh` | Lokasi instalasi |
| `BIN_DIR` | `/usr/local/bin` atau `~/.local/bin` | Lokasi symlink perintah `vyssh` |
| `PORT` | `3000` | Port dashboard pada config baru |
| `BRANCH` | `main` | Branch GitHub yang diunduh |
| `REPO_URL` | tarball repo | Override URL unduhan |
| `VYSSH_SKIP_START` | `0` | Set `1` untuk install tanpa menjalankan server |
| `VYSSH_FORCE` | `0` | Set `1` untuk install ulang tanpa konfirmasi |

Saat install ulang, `config.json` lama otomatis dipertahankan.

---

## Instalasi manual

Cocok untuk development atau jika ingin mengatur sendiri:

```bash
git clone https://github.com/fareldev-hub/vyssh.git
cd vyssh
npm install
cp config.example.json config.json
chmod 600 config.json
nano config.json
npm link
```

Setelah `npm link`, perintah `vyssh` bisa dipakai dari mana saja:

```bash
vyssh
```

Alternatif tanpa `npm link`:

```bash
npm install -g .
# atau jalankan langsung
node src/cli.js
```

> Untuk `npm install -g .`, file `config.json` berada di dalam folder package global. Cara termudah mengedit config adalah memakai installer curl atau `npm link`.

---

## Konfigurasi

Semua pengaturan disimpan di `config.json`:

```json
{
  "PORT": 3000,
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
```

Contoh di atas mengikuti config bawaan installer (`ssh.instabox.sh`). Ganti `SSH_HOST`, `SSH_PORT`, dan `SSH_USERNAME` sesuai server Anda.

| Key | Default | Keterangan |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP dashboard (1-65535) |
| `SSH_HOST` | `127.0.0.1` | Hostname/IP server SSH |
| `SSH_PORT` | `22` | Port SSH (1-65535) |
| `SSH_USERNAME` | kosong | Username SSH, atau token jika memakai mode no-auth |
| `SSH_PASSWORD` | kosong | Password SSH (opsional) |
| `SSH_PRIVATE_KEY_PATH` | kosong | Path private key di mesin lokal (opsional) |
| `SSH_PRIVATE_KEY` | kosong | Isi private key langsung; gunakan `\n` untuk baris baru (opsional) |
| `SSH_NO_AUTH` | `false` | `true` untuk mode token/no-auth |
| `ADMIN_API_KEY` | kosong | Jika diisi, endpoint sensitif wajib header `X-API-Key` |
| `EXPOSED_PORTS` | `[]` | Dikelola otomatis oleh fitur Add Port |
| `NGROK_AUTHTOKEN` | kosong | Token Ngrok default untuk Add Port (opsional) |
| `TUNNELS` | `[]` | State tunnel aktif, dikelola otomatis |

File `config.json` dibuat dengan permission `600` agar hanya pemilik yang bisa membaca.

### Mode autentikasi SSH

**1. Token / no-auth** (username berisi token):

```json
{
  "SSH_USERNAME": "TOKEN_ANDA",
  "SSH_NO_AUTH": true
}
```

**2. Password:**

```json
{
  "SSH_USERNAME": "root",
  "SSH_PASSWORD": "password-anda",
  "SSH_NO_AUTH": false
}
```

**3. Private key dari file:**

```json
{
  "SSH_USERNAME": "root",
  "SSH_PRIVATE_KEY_PATH": "/home/user/.ssh/id_ed25519",
  "SSH_NO_AUTH": false
}
```

**4. Private key langsung di config:**

```json
{
  "SSH_USERNAME": "root",
  "SSH_PRIVATE_KEY": "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----",
  "SSH_NO_AUTH": false
}
```

> Jangan commit `config.json` ke GitHub. File ini sudah masuk `.gitignore`.

---

## Menggunakan CLI `vyssh`

Jalankan tanpa argumen untuk membuka menu interaktif:

```bash
vyssh
```

Tampilan menu:

```text
  vyssh SSH dashboard - By FarelDev · v1.0.0
  1  Start Server         Run in foreground
  2  Start Background     Run detached
  3  Help                 Show all commands
  0  Exit                 Close CLI
```

Navigasi menu:

| Tombol | Aksi |
| --- | --- |
| `↑` / `↓` atau `j` / `k` | Pindah item |
| `Enter` | Jalankan item terpilih |
| `1` / `2` / `3` / `0` | Langsung pilih item |
| `s` | Start foreground |
| `b` | Start background |
| `h` | Tampilkan semua perintah |
| `q` / `Esc` / `Ctrl+C` | Keluar |
| Klik mouse | Pilih item (jika terminal mendukung) |

Untuk menghentikan server background, gunakan perintah `vyssh stop`.

Item **Help** menampilkan daftar semua perintah dengan tampilan kotak yang sama seperti menu. Setelah membaca, tekan **Enter** untuk kembali ke menu.

### Perintah non-interaktif

| Perintah | Keterangan |
| --- | --- |
| `vyssh` atau `vyssh menu` | Buka menu interaktif |
| `vyssh start` | Jalankan server di foreground |
| `vyssh start -b` | Jalankan server di background |
| `vyssh start --background` | Alias background |
| `vyssh start --bg` | Alias background |
| `vyssh background` / `vyssh bg` | Alias background |
| `vyssh stop` | Hentikan server background |
| `vyssh help` / `vyssh -h` | Tampilkan bantuan |
| `vyssh version` / `vyssh -v` | Tampilkan versi |

Contoh:

```bash
# foreground: tampil monitor resource real-time, Ctrl+C untuk berhenti
vyssh start

# background: log ke app.log, PID ke app.pid
vyssh start -b

# cek status
curl http://localhost:3000/health

# hentikan server background
vyssh stop
```

Saat mode foreground, VySSH menampilkan:

- Status server dan uptime
- Bar Health, SSH, CPU, RAM, dan Disk dengan nilai asli
- Panel **SSH SYSTEM INFO** berisi host, kernel, target SSH, uptime remote, dan load average
- Log stream server secara langsung

---

## Dashboard web

Buka `http://localhost:3000` (atau port yang diatur di `config.json`).

Tab yang tersedia:

| Tab | Fungsi |
| --- | --- |
| **Status** | Status koneksi SSH, resource CPU/RAM/Disk, dan informasi host |
| **Terminal** | Shell SSH interaktif via WebSocket; sesi bertahan di server |
| **Desktop** | Remote desktop VNC melalui tunnel SSH |
| **Files** | File manager SFTP |
| **Ports** | Daftar port remote, Add Port via Ngrok, dan tunnel dashboard |
| **Settings** | Ubah konfigurasi SSH, port aplikasi, API key, dan link publik |

Jika `ADMIN_API_KEY` diisi, endpoint sensitif memerlukan header:

```http
X-API-Key: API_KEY_ANDA
```

Di dashboard, API key diambil dari pengaturan yang tersimpan. Untuk request manual:

```bash
curl -H "X-API-Key: API_KEY_ANDA" http://localhost:3000/api/system
```

---

## API

Endpoint publik (tanpa API key):

| Method | Endpoint | Keterangan |
| --- | --- | --- |
| `GET` | `/` | Dashboard web |
| `GET` | `/health` | Status layanan; HTTP 200 jika SSH connected, 503 jika belum |
| `GET` | `/ssh/status` | Detail status koneksi SSH |

Endpoint yang dilindungi `ADMIN_API_KEY` (jika diisi):

| Method | Endpoint | Keterangan |
| --- | --- | --- |
| `POST` | `/ssh/reconnect` | Putuskan lalu sambungkan ulang SSH |
| `POST` | `/ssh/disconnect` | Putuskan koneksi SSH |
| `POST` | `/ssh/test` | Tes koneksi SSH tanpa mengganggu koneksi aktif |
| `GET` | `/api/system` | Statistik CPU, RAM, disk, load, host, dan kernel |
| `GET` | `/api/files` | List direktori remote |
| `GET` | `/api/files/download` | Download file remote |
| `GET` | `/api/files/read` | Baca isi file remote |
| `POST` | `/api/files/upload` | Upload file (maks. 10 MB) |
| `POST` | `/api/files/mkdir` | Buat folder |
| `POST` | `/api/files/delete` | Hapus file/folder |
| `POST` | `/api/files/rename` | Rename file/folder |
| `POST` | `/api/files/save` | Simpan isi file |
| `GET` | `/api/terminal/sessions` | Daftar sesi terminal |
| `POST` | `/api/terminal/sessions` | Buat sesi terminal baru |
| `DELETE` | `/api/terminal/sessions/:id` | Hapus sesi terminal |
| `GET` | `/api/ports` | Daftar port remote; `?scope=all` untuk semua sesi |
| `POST` | `/api/ports/expose` | Add Port via Ngrok |
| `POST` | `/api/ports/remove` | Hapus registrasi port |
| `POST` | `/api/ports/tunnel/stop` | Hentikan tunnel port |
| `GET` | `/api/ngrok/project` | Status tunnel Ngrok dashboard |
| `POST` | `/api/ngrok/project/connect` | Hubungkan dashboard ke Ngrok |
| `POST` | `/api/ngrok/project/disconnect` | Putuskan tunnel dashboard |
| `POST` | `/api/vnc/ticket` | Buat tiket koneksi VNC |
| `GET` | `/api/settings` | Baca konfigurasi (nilai sensitif di-mask) |
| `POST` | `/api/settings` | Simpan konfigurasi dan reconnect SSH |
| `POST` | `/api/settings/reset` | Reset konfigurasi |
| `POST` | `/api/settings/import` | Import konfigurasi JSON |

WebSocket:

| Endpoint | Keterangan |
| --- | --- |
| `WS /ws/terminal?sessionId=...` | Shell SSH persisten; `?reset=1` untuk sesi baru |
| `WS /ws/vnc?ticket=...` | Remote desktop VNC memakai tiket dari `/api/vnc/ticket` |

Contoh:

```bash
# health
curl http://localhost:3000/health

# status SSH
curl http://localhost:3000/ssh/status

# reconnect (jika API key diisi)
curl -X POST -H "X-API-Key: API_KEY_ANDA" http://localhost:3000/ssh/reconnect

# statistik sistem
curl -H "X-API-Key: API_KEY_ANDA" http://localhost:3000/api/system

# add port via ngrok
curl -X POST http://localhost:3000/api/ports/expose \
  -H "Content-Type: application/json" \
  -H "X-API-Key: API_KEY_ANDA" \
  -d '{"port":8000,"via":"ngrok","ngrokToken":""}'
```

---

## Keamanan

VySSH menerapkan beberapa lapisan keamanan:

1. **Config lokal** — `config.json` disimpan dengan permission `600`.
2. **API key opsional** — endpoint sensitif dilindungi `X-API-Key` saat `ADMIN_API_KEY` diisi.
3. **Rate limiting** — maksimal 100 request per menit per IP.
4. **Security headers** — `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, dan `Content-Security-Policy`.
5. **Validasi input** — host, port, username, dan path divalidasi untuk mencegah path traversal dan command injection.
6. **Filter upload** — hanya tipe file yang diizinkan, maksimal 10 MB per file.
7. **Masking nilai sensitif** — password, private key, API key, dan token Ngrok ditampilkan sebagai `***` di API.
8. **WebSocket** — terminal hanya bisa dipakai setelah SSH terhubung dan dikonfigurasi.

> Dashboard ini memberi akses penuh ke server SSH. Jangan expose ke internet tanpa autentikasi tambahan. Gunakan reverse proxy dengan HTTPS, IP allowlist, atau VPN. Sebaiknya jalankan installer dan server sebagai user biasa, bukan `root`.

---

## Deployment

### PM2

```bash
npm install -g pm2
cd ~/.vyssh
pm2 start src/server.js --name vyssh
pm2 save
pm2 startup
```

Perintah PM2:

```bash
pm2 logs vyssh
pm2 restart vyssh
pm2 stop vyssh
```

Jika sebelumnya server dijalankan lewat `vyssh start -b`, hentikan dulu:

```bash
vyssh stop
```

### systemd

Contoh `/etc/systemd/system/vyssh.service`:

```ini
[Unit]
Description=VySSH SSH Dashboard
After=network.target

[Service]
Type=simple
User=USER_ANDA
WorkingDirectory=/home/USER_ANDA/.vyssh
ExecStart=/usr/bin/node /home/USER_ANDA/.vyssh/src/server.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

Aktifkan:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now vyssh
sudo systemctl status vyssh
```

### Reverse proxy

Untuk produksi, jalankan di balik nginx/Caddy dengan HTTPS. Pastikan WebSocket (`/ws/terminal`, `/ws/vnc`) ikut di-proxy dengan header `Upgrade` dan `Connection`.

### Tidak cocok untuk Vercel

VySSH membutuhkan:

- Koneksi SSH **persisten** dan auto-reconnect.
- WebSocket yang stabil.
- Proses latar belakang yang terus berjalan.

Karena itu VySSH **tidak cocok** untuk Vercel/serverless. Gunakan VPS, Railway, Render, Fly.io, Docker, atau server Linux biasa.

---

## Troubleshooting

### Windows native tidak didukung

VySSH hanya resmi mendukung **Linux** dan **WSL**. Jika installer dijalankan dari CMD, PowerShell, atau Git Bash native, hentikan dan pindah ke WSL:

```powershell
wsl --install -d Ubuntu
```

Lalu jalankan ulang installer dari terminal Ubuntu (WSL). Jangan menyalin `node_modules` dari Windows ke Linux; install ulang dependensi di dalam WSL/Linux.

### macOS

macOS belum resmi diuji. Jika tetap ingin mencoba, pastikan Node.js LTS 22+ dan `tar` tersedia. Untuk penggunaan produksi, gunakan Linux.

### `vyssh: command not found`

```bash
source ~/.bashrc
# atau
export PATH="$HOME/.local/bin:$PATH"
```

Cek lokasi binary:

```bash
ls -l /usr/local/bin/vyssh ~/.local/bin/vyssh 2>/dev/null
```

### `/health` mengembalikan 503

Artinya server HTTP jalan, tetapi SSH belum connected. Periksa:

```bash
cat ~/.vyssh/config.json
tail -n 50 ~/.vyssh/app.log
```

Pastikan `SSH_HOST`, `SSH_PORT`, `SSH_USERNAME`, dan metode autentikasi benar. Setelah edit config:

```bash
vyssh stop && vyssh start -b
```

Untuk melihat log langsung di terminal:

```bash
vyssh start
```

### Port sudah dipakai

```bash
ss -ltnp | grep :3000
```

Ganti `PORT` di `config.json`, lalu restart.

### Error native module / `@ngrok/ngrok`

Pastikan `npm install` dijalankan di mesin yang sama dengan tempat aplikasi berjalan (bukan menyalin `node_modules` dari Windows ke Linux). Jika perlu:

```bash
cd ~/.vyssh
rm -rf node_modules package-lock.json
npm install --omit=dev
```

### Perubahan config tidak terasa

Server membaca `config.json` saat start. Restart:

```bash
vyssh stop && vyssh start -b
```

Atau gunakan tab **Settings** di dashboard yang otomatis reconnect SSH.

### Installer berhenti karena direktori sudah ada

```bash
VYSSH_FORCE=1 bash install.sh
```

Atau hapus manual:

```bash
rm -rf ~/.vyssh
```

---

## Struktur project

```text
.
├── .gitattributes        # jaga line ending script tetap LF
├── .nvmrc                # pin Node.js LTS untuk development
├── config.example.json   # contoh konfigurasi
├── install.sh            # installer via curl
├── package.json
├── README.md
├── LICENSE
├── NOTICE
├── public/
│   └── index.html        # dashboard web
├── private/
│   └── web.js            # script dashboard
├── src/
│   ├── cli.js            # CLI `vyssh`
│   ├── config.js         # baca/tulis & validasi config
│   ├── server.js         # Express + WebSocket + API
│   ├── sshManager.js     # koneksi SSH auto-reconnect
│   ├── sshTester.js      # tes koneksi SSH sekali jalan
│   ├── sshAuth.js        # builder auth ssh2
│   ├── terminalSession.js# sesi shell persisten
│   ├── tunnelManager.js  # tunnel Ngrok remote
│   ├── projectTunnelManager.js
│   └── portRegistry.js
└── test/
    └── portRegistry.test.js
```

---

## Development

Gunakan Node.js LTS (minimal v22, disarankan v24). Jika memakai `nvm`:

```bash
nvm use          # membaca .nvmrc (Node.js 24)
```

Lalu:

```bash
npm install
cp config.example.json config.json
npm run dev
```

Menjalankan CLI langsung:

```bash
node src/cli.js
node src/cli.js start
node src/cli.js start -b
node src/cli.js stop
```

Menjalankan test:

```bash
npm test
```

Cek sintaks CLI:

```bash
node --check src/cli.js
```

---

## Uninstall

```bash
vyssh stop
rm -rf ~/.vyssh
rm -f ~/.local/bin/vyssh
# atau jika terpasang di /usr/local/bin
sudo rm -f /usr/local/bin/vyssh
```

Hapus juga baris `export PATH=...` yang ditambahkan installer di `~/.bashrc` atau `~/.zshrc` jika tidak diperlukan lagi.

---

## Lisensi

Apache License 2.0 — Copyright 2026 **fareldev-hub**.

Lihat [LICENSE](LICENSE) dan [NOTICE](NOTICE) untuk detailnya.
