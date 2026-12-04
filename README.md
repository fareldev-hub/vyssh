# VySSH

<p align="center">
  <img src="https://img.shields.io/badge/VySSH-SSH%20Dashboard-6366f1?style=for-the-badge" alt="VySSH" />
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/License-Apache%202.0-blue?style=for-the-badge" alt="Apache 2.0 License" />
</p>

<p align="center">
  A simple and powerful SSH dashboard built with Node.js.<br />
  Manage remote servers through a web dashboard and CLI.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/vyssh">
    <img src="https://img.shields.io/npm/v/vyssh?style=for-the-badge&logo=npm&logoColor=white" alt="npm version" />
  </a>
  <a href="https://www.npmjs.com/package/vyssh">
    <img src="https://img.shields.io/npm/dw/vyssh?style=for-the-badge&color=brightgreen" alt="npm downloads this week" />
  </a>
  <a href="https://www.npmjs.com/package/vyssh">
    <img src="https://img.shields.io/npm/dt/vyssh?style=for-the-badge&color=blueviolet" alt="npm total downloads" />
  </a>
  <a href="https://github.com/fareldev-hub/vyssh">
    <img src="https://img.shields.io/badge/GitHub-Repository-black?style=for-the-badge&logo=github" alt="GitHub Repository" />
  </a>
  <a href="https://github.com/fareldev-hub/vyssh/releases">
    <img src="https://img.shields.io/badge/Download-Latest%20Release-success?style=for-the-badge&logo=github" alt="Latest Release" />
  </a>
</p>

---

## Features

- **SSH Auto-Reconnect** — Automatically reconnects dropped SSH connections with exponential backoff.
- **Web Dashboard** — Manage remote servers through a modern single-page web interface.
- **Persistent Terminal** — Terminal sessions survive page reloads and are resumed on reconnect.
- **SFTP File Manager** — Browse, upload, download, rename, and delete remote files and folders.
- **Remote Desktop** — Access a VNC desktop forwarded through the SSH tunnel.
- **Port Management** — Expose remote ports publicly via Ngrok or serveo tunnels.
- **CLI Interface** — Interactive TUI monitor and command-line controls.
- **Resource Monitor** — Live CPU, RAM, disk, and load gauges with a scrolling server log.

---

## Installation

VySSH can be installed **two ways** — both result in the same global `vyssh` command and share the same configuration location (`~/.vyssh`), so they are interchangeable.

| Method | Best for | Installs to | Config location |
|---|---|---|---|
| `npm install -g vyssh` | Fast, updates easily | `node_modules` | `~/.vyssh-data/config.json` |
| `install.sh` (GitHub) | No npm needed, self-contained | `~/.vyssh` (project dir) | `~/.vyssh-data/config.json` |

### Requirements

- Linux or WSL
- Node.js 22 or newer
- npm (for the npm method, or just Node + the project for the GitHub method)
- curl or wget and tar (for the GitHub method)

### Method 1 — Install via npm

```bash
npm install -g vyssh
```

This registers the global `vyssh` command. Runtime data (config, logs, pid) is stored in `~/.vyssh-data`, so it is not lost when you run `npm update -g vyssh` or `npm uninstall -g vyssh` (the config survives updates; run `vyssh uninstall` to remove it).

### Method 2 — Install from GitHub (installer)

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

The installer automatically:

1. Checks Node.js and required dependencies.
2. Downloads VySSH to `~/.vyssh` (the install directory).
3. Installs npm dependencies.
4. Creates the configuration file in `~/.vyssh-data/config.json`.
5. Registers the `vyssh` command.
6. Displays installation details.
7. Asks whether to run VySSH immediately.

After installation, type `y` and press Enter to launch VySSH.

### Start VySSH

```bash
vyssh
```

### Open Dashboard

```text
http://localhost:3000
```

### Installation Options (GitHub installer)

You can customize the GitHub installer using environment variables.

```bash
INSTALL_DIR="$HOME/vyssh" PORT=8080 VYSSH_SKIP_START=1 \
bash install.sh
```

| Variable | Description |
|---|---|
| `INSTALL_DIR` | Installation directory (default `~/.vyssh`) |
| `BIN_DIR` | CLI command directory |
| `PORT` | Dashboard port |
| `BRANCH` | GitHub branch |
| `REPO_URL` | Custom download URL |
| `VYSSH_SKIP_START` | Install without starting |
| `VYSSH_FORCE` | Reinstall without confirmation |
| `VYSSH_DATA_DIR` | Runtime data dir (default `~/.vyssh-data`) |

> **Note:** For the npm method, the equivalent of the data directory is controlled by the `VYSSH_DATA_DIR` environment variable (default `~/.vyssh-data`).

---

## CLI Commands

| Command | Alias | Description |
|---|---|---|
| `vyssh` | `monitor` | Open the interactive SSH monitor |
| `vyssh start` | `run`, `m` | Start the server in foreground |
| `vyssh start -b` | `bg`, `daemon` | Start the server in the background |
| `vyssh stop` | `kill` | Stop all background server processes |
| `vyssh restart` | — | Restart the background server |
| `vyssh status` | `st` | Show the server status |
| `vyssh logs [n]` | `log` | Show the last *n* log lines (default 30) |
| `vyssh uninstall` | `remove`, `uninst` | Stop the server and remove the VySSH installation |
| `vyssh help` | `-h`, `?` | Display help |
| `vyssh version` | `-v` | Show the version |

### Examples

Start in foreground:

```bash
vyssh start
```

Start in background:

```bash
vyssh start -b
```

Stop server:

```bash
vyssh stop
```

Check server status:

```bash
curl http://localhost:3000/health
```

Uninstall VySSH (stop server, remove CLI command, clean PATH, delete install directory):

```bash
vyssh uninstall
```

---

## How It Works

VySSH is a Node.js application that bridges your local machine with a remote SSH server. It acts as a **local proxy and dashboard** — the web UI never talks to the remote server directly.

### Architecture Overview

```mermaid
flowchart TB
    subgraph LOCAL["Local Machine"]
        direction TB
        UI["🖥️ Web Dashboard<br/><i>public/index.html</i>"]
        API["🔌 Express API<br/><i>REST · WebSocket · SSE</i>"]
        SSH["🔐 SSH Manager<br/><i>ssh2 · auto-reconnect</i>"]
        CFG["⚙️ config.json<br/><i>~/.vyssh-data</i>"]
    end

    subgraph REMOTE["Remote Server"]
        direction TB
        SSHP["🌐 SSH Daemon<br/><i>port 22 / custom</i>"]
        FS["📁 Filesystem<br/><i>SFTP</i>"]
        SHELL["💻 Shell<br/><i>exec / commands</i>"]
        VNC["🖵 VNC Desktop"]
    end

    UI -->|"fetch · XHR · EventSource"| API
    API --> SSH
    SSH -->|"encrypted tunnel"| SSHP
    SSHP --> FS
    SSHP --> SHELL
    SSHP --> VNC
    CFG -.->|"load on start"| API
```

### Security Model

VySSH stores all credentials locally in `~/.vyssh-data/config.json` (file permissions `0600`). The web dashboard only ever talks to the **local Express server** — it never receives raw SSH credentials or opens a direct connection to the remote host.

```mermaid
sequenceDiagram
    participant B as 🖥️ Browser
    participant E as 🔌 Express Local
    participant S as 🔐 ssh2
    participant R as 🌐 Remote SSH

    B->>E: POST /api/settings host user pass
    E->>E: save to ~/.vyssh-data/config.json 0600
    E->>S: connect host port user pass
    S->>R: encrypted SSH handshake
    R-->>S: channel open
    S-->>E: ready
    E-->>B: 200 OK
    Note over B,R: All remote data flows through E only.
    B->>E: GET /api/system
    E->>S: exec system-metrics script
    S->>R: shell channel
    R-->>S: stdout / stderr
    S-->>E: result
    E-->>B: JSON response
```

### Connection Lifecycle

The SSH manager auto-reconnects with **exponential backoff + jitter**, so a dropped connection recovers without user intervention.

```mermaid
stateDiagram-v2
    [*] --> Disconnected
    Disconnected --> Connecting: start / reconnect
    Connecting --> Connected: handshake OK
    Connecting --> Disconnected: error / timeout
    Connected --> Reconnecting: socket closed
    Reconnecting --> Connecting: backoff delay
    Connected --> Disconnected: stop
```

### Communication Channels

| Channel | Protocol | Used For |
|---|---|---|
| Terminal | WebSocket (`/ws/terminal`) | Persistent xterm session over SSH shell |
| VNC Desktop | WebSocket (`/ws/vnc`) | Binary VNC stream forwarded through SSH |
| API | HTTP REST | File ops, settings, system metrics, logs |
| Progress | SSE (`/api/files/jobs/:id/events`) | Live delete / compress / extract progress |
| Upload | XHR + `upload.onprogress` | Byte-level upload progress |

### Request Lifecycle (File Operation)

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as Express API
    participant M as Job Manager
    participant S as SSH SFTP exec
    participant R as Remote

    B->>A: POST /api/files/delete with path
    A->>M: createJob delete
    A-->>B: 202 with jobId
    B->>A: GET /api/files/jobs/:id/events via SSE
    M->>S: open SFTP channel
    S->>R: readdir collect entries
    loop each entry
        M->>S: unlink or rmdir
        M-->>A: progress event with processed / total
        A-->>B: SSE data with processed and total
    end
    M->>A: done
    A-->>B: SSE data with status done
```

---

## Uninstallation

### Quick Uninstall (Recommended)

```bash
vyssh uninstall
```

This single command will:

1. Stop all running VySSH server processes.
2. Delete the runtime data directory `~/.vyssh-data` (config.json, app.log, app.pid).
3. If installed via the GitHub installer, also remove the `vyssh` CLI wrapper, clean the PATH entry from `~/.bashrc`/`~/.zshrc`, and delete the project directory.
4. If installed via npm, tell you to finish with `npm uninstall -g vyssh`.

---

### Uninstall (npm install)

```bash
vyssh uninstall          # stops server + removes ~/.vyssh-data
npm uninstall -g vyssh  # removes the npm package itself
```

### Uninstall (GitHub installer)

```bash
vyssh uninstall          # stops server, removes data dir, CLI wrapper, and project files
```

### Manual Uninstall

If you cannot run `vyssh uninstall`, or need to remove leftover files:

#### 1. Stop the server

```bash
vyssh stop
```

#### 2. Remove the CLI command

```bash
# GitHub installer
sudo rm -f /usr/local/bin/vyssh
rm -f "$HOME/.local/bin/vyssh"

# npm
npm uninstall -g vyssh
```

#### 3. Remove the data directory (config, logs, pid)

```bash
rm -rf "$HOME/.vyssh-data"
```

#### 4. Remove the project files (GitHub installer only)

The GitHub installer places the project in `$INSTALL_DIR` (default `~/.vyssh`).
The runtime data is kept separate in `~/.vyssh-data`, so you can remove them
independently.

```bash
rm -rf "$INSTALL_DIR"   # default: ~/.vyssh
```

#### 5. Remove installer PATH entry

If the GitHub installer added a PATH entry to your `.bashrc` or `.zshrc`, remove it:

```bash
sed -i '/# Added by vyssh installer/d' ~/.bashrc
sed -i '\|export PATH=.*\.local/bin|d' ~/.bashrc
```

For Zsh users, check `~/.zshrc` and remove any VySSH-related PATH entry manually.

#### 6. Restart Terminal

Close and reopen your terminal (or run `source ~/.bashrc` / `source ~/.zshrc`).

VySSH and its configuration will now be removed.

> **Warning:** Uninstallation permanently deletes the `~/.vyssh-data` directory and its `config.json` file. Back up your configuration before proceeding if you need it later. Node.js and npm will not be removed.

---

## Developer

<p align="center">
  <img src="https://github.com/fareldev-hub.png" width="120" height="120" alt="Farel Alfareza" />
</p>

<h3 align="center">Farel Alfareza</h3>

<p align="center">
  Web & App Developer · Indonesia<br />
  Building tools and applications with a focus on functionality and simplicity.
</p>

<p align="center">
  <a href="https://github.com/fareldev-hub">
    <img src="https://img.shields.io/badge/GitHub-@fareldev--hub-black?style=for-the-badge&logo=github" alt="GitHub Profile" />
  </a>
  <a href="https://fareldev.biz.id">
    <img src="https://img.shields.io/badge/Website-fareldev.biz.id-blue?style=for-the-badge&logo=google-chrome&logoColor=white" alt="Developer Website" />
  </a>
</p>

---

## License

Copyright © 2026 Farel Alfareza.

Licensed under the **Apache License 2.0**.

See [LICENSE](LICENSE) for details.