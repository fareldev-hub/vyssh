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
  <a href="https://github.com/fareldev-hub/vyssh">
    <img src="https://img.shields.io/badge/GitHub-Repository-black?style=for-the-badge&logo=github" alt="GitHub Repository" />
  </a>
  <a href="https://github.com/fareldev-hub/vyssh/releases">
    <img src="https://img.shields.io/badge/Download-Latest%20Release-success?style=for-the-badge&logo=github" alt="Latest Release" />
  </a>
</p>

---

## Features

- **SSH Auto-Reconnect** — Automatically reconnects dropped SSH connections.
- **Web Dashboard** — Manage SSH through a web interface.
- **Persistent Terminal** — Terminal sessions survive page reloads.
- **SFTP File Manager** — Manage remote files and folders.
- **Remote Desktop** — Access VNC through SSH tunneling.
- **Port Management** — Manage remote ports with Ngrok.
- **CLI Interface** — Interactive menu and command-line controls.
- **Resource Monitor** — Monitor CPU, RAM, disk, and server status.

---

## Installation

### Requirements

- Linux or WSL
- Node.js 22 or newer
- npm
- curl or wget
- tar

### Quick Install

Install VySSH with one command:

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

The installer automatically:

1. Checks Node.js and required dependencies.
2. Downloads VySSH.
3. Installs npm dependencies.
4. Creates the configuration file.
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

### Installation Options

You can customize the installation using environment variables.

```bash
INSTALL_DIR="$HOME/vyssh" PORT=8080 VYSSH_SKIP_START=1 \
bash install.sh
```

| Variable | Description |
|---|---|
| `INSTALL_DIR` | Installation directory |
| `BIN_DIR` | CLI command directory |
| `PORT` | Dashboard port |
| `BRANCH` | GitHub branch |
| `REPO_URL` | Custom download URL |
| `VYSSH_SKIP_START` | Install without starting |
| `VYSSH_FORCE` | Reinstall without confirmation |

---

## CLI Commands

| Command | Description |
|---|---|
| `vyssh` | Open interactive menu |
| `vyssh menu` | Open interactive menu |
| `vyssh start` | Start server in foreground |
| `vyssh start -b` | Start server in background |
| `vyssh start --background` | Background mode |
| `vyssh start --bg` | Background alias |
| `vyssh background` | Start background server |
| `vyssh bg` | Background alias |
| `vyssh stop` | Stop background server |
| `vyssh help` | Display help |
| `vyssh -h` | Display help |
| `vyssh version` | Show version |
| `vyssh -v` | Show version |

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

---

## Uninstallation

To completely remove VySSH, run the following commands.

### 1. Remove the CLI command

```bash
sudo rm -f /usr/local/bin/vyssh
rm -f "$HOME/.local/bin/vyssh"
```

### 2. Remove installation directory

```bash
rm -rf "$HOME/.vyssh"
```

### 3. Remove installer PATH entry (Optional)

If the installer added a PATH entry to your `.bashrc`, remove it:

```bash
sed -i '/# Added by vyssh installer/d' ~/.bashrc
sed -i '\|export PATH=.*\.local/bin|d' ~/.bashrc
```

For Zsh users, check `~/.zshrc` and remove any VySSH-related PATH entry manually.

### 4. Restart Terminal

Close and reopen your terminal.

VySSH and its local configuration will now be removed.

> **Warning:** Uninstallation permanently deletes the VySSH installation directory and its `config.json` file. Back up your configuration before proceeding if you need it later. Node.js and npm will not be removed.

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