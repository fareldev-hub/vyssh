# VySSH

[![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Platform](https://img.shields.io/badge/platform-Linux%20%7C%20WSL-blue?logo=linux&logoColor=white)](#platform)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

VySSH is a web-based + CLI SSH dashboard that keeps SSH connections online. Suitable for VPSs, remote servers, or SSH services that use a token as the username.

One command to install:

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

Then run:

```bash
vyssh
```

---

## Features

- **SSH auto-connect, auto-reconnect, and keepalive** — connections are restored automatically when dropped.
- **Web dashboard** with Status, Terminal, Desktop (VNC), Files, Ports, and Settings tabs.
- **Persistent web terminal** — shell sessions are stored on the server; reloading the page or a brief disconnect does not remove the session. History (scrollback) is replayed automatically.
- **SFTP file manager** — list, upload, download, create folders, rename, delete, edit, and save remote files.
- **Remote port management** — view ports/processes via `ss`/`netstat`, then create a public link with Ngrok through the **Add Port** feature.
- **Ngrok tunnel for the local dashboard** — expose the VySSH dashboard with Basic Auth.
- **Remote desktop (VNC)** — open VNC connections through an SSH tunnel.
- **`vyssh` TUI CLI** — interactive menu, real-time resource monitor, and non-interactive commands.
- **Basic security** — optional API key, rate limiting, security headers, input validation, and permission `600` for `config.json`.

---

## Requirements

- **Node.js LTS 22 or newer** and npm — **Node.js 24 LTS** recommended
- `curl` or `wget`
- `tar`
- **Linux** (including WSL) — the officially supported platform
- A target SSH server reachable from this machine

> Old Node.js versions like **v16, v18, and v20 are EOL** and no longer receive security patches. The installer rejects Node.js below v22 and odd-numbered EOL releases (e.g. v23/v25). Always use an **even-numbered LTS** release (v22, v24, v26, ...).

### Platform

| Platform | Status |
| --- | --- |
| **Linux** (VPS, server, container) | ✅ Supported |
| **WSL** (Ubuntu/Debian on Windows) | ✅ Supported |
| **macOS** | ⚠️ Not officially tested — may work, not guaranteed |
| **Windows native** (CMD/PowerShell/Git Bash) | ❌ Not supported — use WSL |

The installer uses `symlink`, permission `600`, and Linux-specific process signals. Because of that, Windows native is not fully supported. On Windows, install WSL and then run all commands from the Ubuntu terminal:

```powershell
wsl --install -d Ubuntu
```

Once Ubuntu is installed, open the WSL terminal and continue to the installation section below.

Check the Node version:

```bash
node -v
npm -v
```

If Node is not yet installed on Debian/Ubuntu, install Node.js 24 LTS:

```bash
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
```

---

## Quick install via curl

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

The installer will:

1. Check for Node.js, npm, and `tar`.
2. Download the source from the GitHub repository.
3. Run `npm install`.
4. Create `~/.vyssh/config.json` with permission `600`.
5. Register the global `vyssh` command in `/usr/local/bin` or `~/.local/bin`.
6. Start the server in the background.

Default locations:

| Item | Location |
| --- | --- |
| Installation | `~/.vyssh` |
| Config | `~/.vyssh/config.json` |
| Server log | `~/.vyssh/app.log` |
| Server PID | `~/.vyssh/app.pid` |
| Dashboard | `http://localhost:3000` |

> Want to read the script before running it? Download it and inspect the contents:
>
> ```bash
> curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh -o install.sh
> less install.sh
> bash install.sh
> ```

### After installation

Edit the SSH configuration:

```bash
nano ~/.vyssh/config.json
```

Then restart the server so the new configuration takes effect:

```bash
vyssh stop && vyssh start -b
```

Open the dashboard:

```text
http://localhost:3000
```

If you see `vyssh: command not found`, reload your shell:

```bash
source ~/.bashrc
# or
source ~/.zshrc
```

Or add PATH manually:

```bash
export PATH="$HOME/.local/bin:$PATH"
```

### Installer options

All options can be passed as environment variables:

```bash
INSTALL_DIR="$HOME/vyssh" PORT=8080 VYSSH_SKIP_START=1 \
  bash install.sh
```

| Variable | Default | Description |
| --- | --- | --- |
| `INSTALL_DIR` | `~/.vyssh` | Installation location |
| `BIN_DIR` | `/usr/local/bin` or `~/.local/bin` | Location of the `vyssh` command symlink |
| `PORT` | `3000` | Dashboard port in the new config |
| `BRANCH` | `main` | GitHub branch to download |
| `REPO_URL` | repo tarball | Override download URL |
| `VYSSH_SKIP_START` | `0` | Set `1` to install without starting the server |
| `VYSSH_FORCE` | `0` | Set `1` to reinstall without confirmation |

When reinstalling, the old `config.json` is automatically preserved.

---

## Manual installation

Suitable for development or if you want to configure things yourself:

```bash
git clone https://github.com/fareldev-hub/vyssh.git
cd vyssh
npm install
cp config.example.json config.json
chmod 600 config.json
nano config.json
npm link
```

After `npm link`, the `vyssh` command can be used from anywhere:

```bash
vyssh
```

Alternative without `npm link`:

```bash
npm install -g .
# or run it directly
node src/cli.js
```

> With `npm install -g .`, the `config.json` file lives inside the global package folder. The easiest way to edit the config is to use the curl installer or `npm link`.

---

## Configuration

All settings are stored in `config.json`:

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

The example above follows the installer's default config (`ssh.instabox.sh`). Change `SSH_HOST`, `SSH_PORT`, and `SSH_USERNAME` to match your server.

| Key | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | Dashboard HTTP port (1-65535) |
| `SSH_HOST` | `127.0.0.1` | SSH server hostname/IP |
| `SSH_PORT` | `22` | SSH port (1-65535) |
| `SSH_USERNAME` | empty | SSH username, or a token when using no-auth mode |
| `SSH_PASSWORD` | empty | SSH password (optional) |
| `SSH_PRIVATE_KEY_PATH` | empty | Path to the private key on the local machine (optional) |
| `SSH_PRIVATE_KEY` | empty | The private key contents inline; use `\n` for new lines (optional) |
| `SSH_NO_AUTH` | `false` | `true` for token/no-auth mode |
| `ADMIN_API_KEY` | empty | If set, sensitive endpoints require the `X-API-Key` header |
| `EXPOSED_PORTS` | `[]` | Managed automatically by the Add Port feature |
| `NGROK_AUTHTOKEN` | empty | Default Ngrok token for Add Port (optional) |
| `TUNNELS` | `[]` | Active tunnel state, managed automatically |

The `config.json` file is created with permission `600` so that only the owner can read it.

### SSH authentication modes

**1. Token / no-auth** (the username contains a token):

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

**3. Private key from a file:**

```json
{
  "SSH_USERNAME": "root",
  "SSH_PRIVATE_KEY_PATH": "/home/user/.ssh/id_ed25519",
  "SSH_NO_AUTH": false
}
```

**4. Private key inline in the config:**

```json
{
  "SSH_USERNAME": "root",
  "SSH_PRIVATE_KEY": "-----BEGIN OPENSSH PRIVATE KEY-----\n...\n-----END OPENSSH PRIVATE KEY-----",
  "SSH_NO_AUTH": false
}
```

> Do not commit `config.json` to GitHub. This file is already in `.gitignore`.

---

## Using the `vyssh` CLI

Run without arguments to open the interactive menu:

```bash
vyssh
```

Menu appearance:

```text
  vyssh SSH dashboard - By FarelDev · v1.0.0
  1  Start Server         Run in foreground
  2  Start Background     Run detached
  3  Help                 Show all commands
  0  Exit                 Close CLI
```

Menu navigation:

| Key | Action |
| --- | --- |
| `↑` / `↓` or `j` / `k` | Move between items |
| `Enter` | Run the selected item |
| `1` / `2` / `3` / `0` | Select an item directly |
| `s` | Start foreground |
| `b` | Start background |
| `h` | Show all commands |
| `q` / `Esc` / `Ctrl+C` | Quit |
| Mouse click | Select an item (if the terminal supports it) |

To stop the background server, use the command `vyssh stop`.

The **Help** item shows a list of all commands in the same box-style view as the menu. After reading, press **Enter** to return to the menu.

### Non-interactive commands

| Command | Description |
| --- | --- |
| `vyssh` or `vyssh menu` | Open the interactive menu |
| `vyssh start` | Run the server in the foreground |
| `vyssh start -b` | Run the server in the background |
| `vyssh start --background` | background alias |
| `vyssh start --bg` | background alias |
| `vyssh background` / `vyssh bg` | background alias |
| `vyssh stop` | Stop the background server |
| `vyssh help` / `vyssh -h` | Show help |
| `vyssh version` / `vyssh -v` | Show version |

Examples:

```bash
# foreground: shows a real-time resource monitor, Ctrl+C to stop
vyssh start

# background: logs to app.log, PID to app.pid
vyssh start -b

# check status
curl http://localhost:3000/health

# stop the background server
vyssh stop
```

In foreground mode, VySSH displays:

- Server status and uptime
- Health, SSH, CPU, RAM, and Disk bars with actual values
- **SSH SYSTEM INFO** panel containing host, kernel, SSH target, remote uptime, and load average
- Live server log stream

---

## Web dashboard

Open `http://localhost:3000` (or the port set in `config.json`).

Available tabs:

| Tab | Purpose |
| --- | --- |
| **Status** | SSH connection status, CPU/RAM/Disk resources, and host information |
| **Terminal** | Interactive SSH shell over WebSocket; sessions persist on the server |
| **Desktop** | VNC remote desktop over an SSH tunnel |
| **Files** | SFTP file manager |
| **Ports** | Remote port list, Add Port via Ngrok, and dashboard tunnel |
| **Settings** | Change SSH configuration, application port, API key, and public link |

If `ADMIN_API_KEY` is set, sensitive endpoints require the header:

```http
X-API-Key: API_KEY_ANDA
```

In the dashboard, the API key is taken from the saved settings. For manual requests:

```bash
curl -H "X-API-Key: API_KEY_ANDA" http://localhost:3000/api/system
```

---

## API

Public endpoints (no API key):

| Method | Endpoint | Description |
| --- | --- | --- |
| `GET` | `/` | Web dashboard |
| `GET` | `/health` | Service status; HTTP 200 if SSH is connected, 503 if not |
| `GET` | `/ssh/status` | SSH connection status details |

Endpoints protected by `ADMIN_API_KEY` (if set):

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/ssh/reconnect` | Disconnect and then reconnect SSH |
| `POST` | `/ssh/disconnect` | Disconnect the SSH connection |
| `POST` | `/ssh/test` | Test the SSH connection without disturbing the active one |
| `GET` | `/api/system` | CPU, RAM, disk, load, host, and kernel statistics |
| `GET` | `/api/files` | List remote directory |
| `GET` | `/api/files/download` | Download a remote file |
| `GET` | `/api/files/read` | Read a remote file's contents |
| `POST` | `/api/files/upload` | Upload a file (max. 10 MB) |
| `POST` | `/api/files/mkdir` | Create a folder |
| `POST` | `/api/files/delete` | Delete file/folder |
| `POST` | `/api/files/rename` | Rename file/folder |
| `POST` | `/api/files/save` | Save file contents |
| `GET` | `/api/terminal/sessions` | List terminal sessions |
| `POST` | `/api/terminal/sessions` | Create a new terminal session |
| `DELETE` | `/api/terminal/sessions/:id` | Delete a terminal session |
| `GET` | `/api/ports` | Remote port list; `?scope=all` for all sessions |
| `POST` | `/api/ports/expose` | Add Port via Ngrok |
| `POST` | `/api/ports/remove` | Remove a port registration |
| `POST` | `/api/ports/tunnel/stop` | Stop a port tunnel |
| `GET` | `/api/ngrok/project` | Dashboard Ngrok tunnel status |
| `POST` | `/api/ngrok/project/connect` | Connect the dashboard to Ngrok |
| `POST` | `/api/ngrok/project/disconnect` | Disconnect the dashboard tunnel |
| `POST` | `/api/vnc/ticket` | Create a VNC connection ticket |
| `GET` | `/api/settings` | Read configuration (sensitive values masked) |
| `POST` | `/api/settings` | Save configuration and reconnect SSH |
| `POST` | `/api/settings/reset` | Reset configuration |
| `POST` | `/api/settings/import` | Import JSON configuration |

WebSocket:

| Endpoint | Description |
| --- | --- |
| `WS /ws/terminal?sessionId=...` | Persistent SSH shell; `?reset=1` for a new session |
| `WS /ws/vnc?ticket=...` | VNC remote desktop using a ticket from `/api/vnc/ticket` |

Examples:

```bash
# health
curl http://localhost:3000/health

# SSH status
curl http://localhost:3000/ssh/status

# reconnect (if API key is set)
curl -X POST -H "X-API-Key: API_KEY_ANDA" http://localhost:3000/ssh/reconnect

# system statistics
curl -H "X-API-Key: API_KEY_ANDA" http://localhost:3000/api/system

# add port via ngrok
curl -X POST http://localhost:3000/api/ports/expose \
  -H "Content-Type: application/json" \
  -H "X-API-Key: API_KEY_ANDA" \
  -d '{"port":8000,"via":"ngrok","ngrokToken":""}'
```

---

## Security

VySSH applies several layers of security:

1. **Local config** — `config.json` is stored with permission `600`.
2. **Optional API key** — sensitive endpoints are protected by `X-API-Key` when `ADMIN_API_KEY` is set.
3. **Rate limiting** — maximum 100 requests per minute per IP.
4. **Security headers** — `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Content-Security-Policy`.
5. **Input validation** — host, port, username, and path are validated to prevent path traversal and command injection.
6. **Upload filter** — only allowed file types, up to 10 MB per file.
7. **Sensitive value masking** — passwords, private keys, API keys, and Ngrok tokens are displayed as `***` in the API.
8. **WebSocket** — the terminal can only be used after SSH is connected and configured.

> This dashboard gives full access to your SSH server. Do not expose it to the internet without additional authentication. Use a reverse proxy with HTTPS, an IP allowlist, or a VPN. Preferably run the installer and server as a regular user, not `root`.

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

PM2 commands:

```bash
pm2 logs vyssh
pm2 restart vyssh
pm2 stop vyssh
```

If the server was previously started with `vyssh start -b`, stop it first:

```bash
vyssh stop
```

### systemd

Example `/etc/systemd/system/vyssh.service`:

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

Enable it:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now vyssh
sudo systemctl status vyssh
```

### Reverse proxy

For production, run it behind nginx/Caddy with HTTPS. Make sure WebSocket (`/ws/terminal`, `/ws/vnc`) is also proxied with the `Upgrade` and `Connection` headers.

### Not suitable for Vercel

VySSH requires:

- **Persistent** SSH connections and auto-reconnect.
- A stable WebSocket.
- A continuously running background process.

Because of that, VySSH is **not suitable** for Vercel/serverless. Use a VPS, Railway, Render, Fly.io, Docker, or a regular Linux server.

---

## Troubleshooting

### Windows native is not supported

VySSH only officially supports **Linux** and **WSL**. If you run the installer from native CMD, PowerShell, or Git Bash, stop and switch to WSL:

```powershell
wsl --install -d Ubuntu
```

Then run the installer again from the Ubuntu (WSL) terminal. Do not copy `node_modules` from Windows to Linux; reinstall the dependencies inside WSL/Linux.

### macOS

macOS has not been officially tested. If you still want to try, make sure Node.js LTS 22+ and `tar` are available. For production use, use Linux.

### `vyssh: command not found`

```bash
source ~/.bashrc
# or
export PATH="$HOME/.local/bin:$PATH"
```

Check the binary location:

```bash
ls -l /usr/local/bin/vyssh ~/.local/bin/vyssh 2>/dev/null
```

### `/health` returns 503

That means the HTTP server is running, but SSH is not connected yet. Check:

```bash
cat ~/.vyssh/config.json
tail -n 50 ~/.vyssh/app.log
```

Make sure `SSH_HOST`, `SSH_PORT`, `SSH_USERNAME`, and the authentication method are correct. After editing the config:

```bash
vyssh stop && vyssh start -b
```

To watch the logs live in the terminal:

```bash
vyssh start
```

### Port already in use

```bash
ss -ltnp | grep :3000
```

Change `PORT` in `config.json`, then restart.

### Native module / `@ngrok/ngrok` error

Make sure `npm install` is run on the same machine where the application will run (rather than copying `node_modules` from Windows to Linux). If needed:

```bash
cd ~/.vyssh
rm -rf node_modules package-lock.json
npm install --omit=dev
```

### Config changes don't take effect

The server reads `config.json` at start. Restart:

```bash
vyssh stop && vyssh start -b
```

Or use the **Settings** tab in the dashboard, which reconnects SSH automatically.

### Installer stops because the directory already exists

```bash
VYSSH_FORCE=1 bash install.sh
```

Or delete it manually:

```bash
rm -rf ~/.vyssh
```

---

## Project structure

```text
.
├── .gitattributes        # keep script line endings LF
├── .nvmrc                # pin Node.js LTS for development
├── config.example.json   # example configuration
├── install.sh            # installer via curl
├── package.json
├── README.md
├── LICENSE
├── NOTICE
├── public/
│   └── index.html        # web dashboard
├── private/
│   └── web.js            # dashboard script
├── src/
│   ├── cli.js            # CLI `vyssh`
│   ├── config.js         # read/write & validate config
│   ├── server.js         # Express + WebSocket + API
│   ├── sshManager.js     # auto-reconnect SSH connection
│   ├── sshTester.js      # one-shot SSH connection test
│   ├── sshAuth.js        # ssh2 auth builder
│   ├── terminalSession.js# persistent shell session
│   ├── tunnelManager.js  # remote Ngrok tunnel
│   ├── projectTunnelManager.js
│   └── portRegistry.js
└── test/
    └── portRegistry.test.js
```

---

## Development

Use Node.js LTS (minimum v22, v24 recommended). If using `nvm`:

```bash
nvm use          # reads .nvmrc (Node.js 24)
```

Then:

```bash
npm install
cp config.example.json config.json
npm run dev
```

Running the CLI directly:

```bash
node src/cli.js
node src/cli.js start
node src/cli.js start -b
node src/cli.js stop
```

Running tests:

```bash
npm test
```

Check CLI syntax:

```bash
node --check src/cli.js
```

---

## Uninstall

```bash
vyssh stop
rm -rf ~/.vyssh
rm -f ~/.local/bin/vyssh
# or if installed in /usr/local/bin
sudo rm -f /usr/local/bin/vyssh
```

Also remove the `export PATH=...` line that the installer added to `~/.bashrc` or `~/.zshrc` if it is no longer needed.

---

## License

Apache License 2.0 — Copyright 2026 **fareldev-hub**.

See [LICENSE](LICENSE) and [NOTICE](NOTICE) for details.
