<p align="center">
  <img src="public/banner.png" width="100%" alt="VySSH" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/VySSH-SSH%20Dashboard-6366f1?style=for-the-badge" alt="VySSH" />
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/License-Apache%202.0-blue?style=for-the-badge" alt="Apache 2.0 License" />
  <a href="https://github.com/fareldev-hub/vyssh">
    <img src="https://img.shields.io/badge/GitHub-Repository-black?style=for-the-badge&logo=github" alt="GitHub Repository" />
  </a>
  <a href="https://github.com/fareldev-hub/vyssh/releases">
    <img src="https://img.shields.io/badge/Download-Latest%20Release-success?style=for-the-badge&logo=github" alt="Latest Release" />
  </a>
  <a href="https://www.npmjs.com/package/@fareldev-hub/vyssh">
    <img src="https://img.shields.io/badge/npm-%40fareldev--hub%2Fvyssh-CB3837?style=for-the-badge&logo=npm&logoColor=white" alt="npm @fareldev-hub/vyssh" />
  </a>
</p>

<p align="center">
  <a href="#-features">Features</a> ·
  <a href="#-installation">Installation</a> ·
  <a href="#-quick-start">Quick Start</a> ·
  <a href="#-cli-commands">CLI Commands</a> ·
  <a href="#-how-it-works">How It Works</a> ·
  <a href="#-uninstallation">Uninstallation</a>
</p>

---

## Features

| Feature | Description |
|---|---|
| **SSH Auto-Reconnect** | Automatically reconnects dropped SSH connections with exponential backoff + jitter. |
| **Web Dashboard** | Manage remote servers through a modern single-page web interface. |
| **Persistent Terminal** | Terminal sessions survive page reloads and are resumed on reconnect. |
| **SFTP File Manager** | Browse, upload, download, rename, and delete remote files and folders. |
| **Remote Desktop** | Access a VNC desktop forwarded through the SSH tunnel. |
| **Port Management** | Expose remote ports publicly via Ngrok tunnels. |
| **CLI Interface** | Interactive TUI monitor and command-line controls. |
| **Resource Monitor** | Live CPU, RAM, disk, and load gauges; view server logs with `vyssh logs`. |

---

## Installation

> VySSH is installed from **GitHub** via `install.sh`. The installer downloads the project, installs dependencies, creates the configuration, and registers the global `vyssh` command. Runtime data (config, logs, pid) is kept separately in `~/.vyssh-data`, so it survives project updates.

**Supported tools:**

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/npm-any-CB3837?style=for-the-badge&logo=npm&logoColor=white" alt="npm" />
  <img src="https://img.shields.io/badge/curl-4E5C29?style=for-the-badge&logo=gnubash&logoColor=white" alt="curl" />
  <img src="https://img.shields.io/badge/wget-4E5C29?style=for-the-badge&logo=gnubash&logoColor=white" alt="wget" />
  <img src="https://img.shields.io/badge/tar-4E5C29?style=for-the-badge&logo=gnutar&logoColor=white" alt="tar" />
  <img src="https://img.shields.io/badge/Linux-111111?style=for-the-badge&logo=linux&logoColor=white" alt="Linux" />
  <img src="https://img.shields.io/badge/Git%20Bash-F05032?style=for-the-badge&logo=git&logoColor=white" alt="Git Bash" />
  <img src="https://img.shields.io/badge/Termux-000000?style=for-the-badge&logo=android&logoColor=white" alt="Termux" />
</p>

### Install

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

To update, simply re-run the same command.

---

## Quick Start

**1. Start VySSH**

```bash
vyssh
```

**2. Open the dashboard in your browser**

```text
http://localhost:3000
```

**3. Configure your SSH server** in the dashboard settings (host, port, user, password/key) — then enjoy a persistent terminal, file manager, and remote desktop.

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

## How It Works

VySSH is a Node.js application that bridges your local machine with a remote SSH server. It acts as a **local proxy and dashboard** — the web UI never talks to the remote server directly.

### Architecture Overview

```mermaid
flowchart TB
    subgraph LOCAL["Local Machine"]
        direction TB
        UI["Web Dashboard<br/><i>public/index.html</i>"]
        API["Express API<br/><i>REST · WebSocket · SSE</i>"]
        SSH["SSH Manager<br/><i>ssh2 · auto-reconnect</i>"]
        CFG["config.json<br/><i>~/.vyssh-data</i>"]
    end

    subgraph REMOTE["Remote Server"]
        direction TB
        SSHP["SSH Daemon<br/><i>port 22 / custom</i>"]
        FS["Filesystem<br/><i>SFTP</i>"]
        SHELL["Shell<br/><i>exec / commands</i>"]
        VNC["VNC Desktop"]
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
    participant B as Browser
    participant E as Express Local
    participant S as ssh2
    participant R as Remote SSH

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
3. Remove the `vyssh` CLI wrapper, clean the PATH entry from `~/.bashrc`/`~/.zshrc`, and delete the project directory.

<details>
<summary><b>Manual Uninstall</b> (click to expand)</summary>

If you cannot run `vyssh uninstall`, or need to remove leftover files:

#### 1. Stop the server

```bash
vyssh stop
```

#### 2. Remove the CLI command

```bash
sudo rm -f /usr/local/bin/vyssh
rm -f "$HOME/.local/bin/vyssh"
```

#### 3. Remove the data directory (config, logs, pid)

```bash
rm -rf "$HOME/.vyssh-data"
```

#### 4. Remove the project files

The GitHub installer places the project in `$INSTALL_DIR` (default `~/.vyssh`).
The runtime data is kept separate in `~/.vyssh-data`, so you can remove them independently.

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

</details>

---

</br>
<p align="center">
  <a href="https://github.com/fareldev-hub">
    <img src="https://img.shields.io/badge/GitHub-@fareldev--hub-black?style=for-the-badge&logo=github" alt="GitHub Profile" />
  </a>
  <a href="https://fareldev.biz.id">
    <img src="https://img.shields.io/badge/Website-fareldev.biz.id-blue?style=for-the-badge&logo=google-chrome&logoColor=white" alt="Developer Website" />
  </a>
</p>

## License

Copyright © 2026 Farel Alfareza.

Licensed under the **[Apache License 2.0](LICENSE)**.

See [LICENSE](LICENSE) for details.

---

<p align="center">
  Made with care by <a href="https://github.com/fareldev-hub">fareldev-hub</a>
</p>
