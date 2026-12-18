<div align="center">

<img src="public/banner.png" width="88%" alt="VySSH Dashboard" />

# VySSH

**Self-hosted SSH operations dashboard for terminal, remote desktop, files, tunnels, metrics, and GeoDash network visibility.**

<a href="https://www.npmjs.com/package/vyssh">
  <img src="https://img.shields.io/npm/v/vyssh?style=for-the-badge&logo=npm&logoColor=white&label=latest" alt="npm latest" />
</a>
<img src="https://img.shields.io/badge/node.js-22+-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22+" />
<img src="https://img.shields.io/badge/license-Apache_2.0-4b5563?style=for-the-badge" alt="Apache 2.0" />
<img src="https://img.shields.io/npm/dm/vyssh?style=for-the-badge&logo=npm&logoColor=white&label=monthly" alt="Monthly downloads" />

<a href="https://github.com/fareldev-hub/vyssh">GitHub</a> · <a href="https://github.com/fareldev-hub/vyssh/releases">Releases</a> · <a href="https://www.npmjs.com/package/vyssh">npm</a>

</div>

---

## Overview

VySSH is a local management hub for one or many SSH servers. It keeps SSH connections alive, gives the browser a terminal and file manager, exposes port and tunnel controls, and runs noVNC remote desktop through an SSH forward. The dashboard also visualizes server uptime, CPU, connection history, public IP locations, and network activity.

<p align="center">
  <a href="public/thumbnail.png">
    <img src="public/thumbnail.png" width="72%" alt="VySSH dashboard preview" />
  </a>
</p>

## Highlights

| Area | What VySSH provides |
|---|---|
| Multi-host SSH | Save and switch profiles, reconnect automatically, and monitor each host independently |
| Terminal | Browser terminal with persistent sessions and host-scoped history |
| Remote desktop | VNC over SSH tunnel with active VNC port discovery |
| File manager | Browse, upload, download, rename, move, archive, and extract remote files |
| Ports and tunnels | Manage project ports, public exposure, and tunnel tools |
| GeoDash | Silver/black world map, animated SSH links, country distribution, host uptime, and status history |
| Metrics | Persisted CPU, connection signal, and uptime history per SSH host |
| Security | Optional login gate, API key support, masked credentials, and local configuration storage |
| Routes | Dedicated browser routes for Terminal, GeoDash, Desktop, Files, Logs, Settings, Environment, and Ports |


### Requirements

- Node.js 22 or newer
- npm
- Linux, macOS, Git Bash, WSL, or Termux
- An SSH server for remote operations

### Install with npm

```bash
npm install -g vyssh
```

### Run

```bash
vyssh
```

Open:

```text
http://localhost:3000
```

### Install with the GitHub script

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
vyssh
```

## CLI

| Command | Alias | Action |
|---|---|---|
| `vyssh` | `monitor` | Start the interactive monitor |
| `vyssh start` | `run`, `m` | Start VySSH in the foreground |
| `vyssh start -b` | `bg`, `daemon` | Start VySSH in the background |
| `vyssh stop` | `kill` | Stop background VySSH processes |
| `vyssh restart` | - | Restart the background server |
| `vyssh status` | `st` | Show server status |
| `vyssh logs [n]` | `log` | Show recent log lines |
| `vyssh uninstall` | `remove`, `uninst` | Remove VySSH runtime and CLI files |
| `vyssh help` | `-h`, `?` | Show CLI help |
| `vyssh version` | `-v` | Show the installed version |

<p align="center">
  <a href="public/diagram.png">
    <img src="public/diagram.png" width="92%" alt="VySSH architecture diagram" />
  </a>
</p>


## Update

```bash
npm update -g vyssh
```

Or rerun the GitHub installer:

```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```

## Uninstallation

### npm installation

```bash
npm uninstall -g vyssh
rm -rf "$HOME/.vyssh-data"
```

### GitHub installer

```bash
vyssh uninstall
```

The uninstall command stops VySSH processes, removes the CLI wrapper, cleans the installer PATH entry, deletes the project directory, and removes runtime data.

<details>
<summary>Manual cleanup</summary>

```bash
vyssh stop
sudo rm -f /usr/local/bin/vyssh
rm -f "$HOME/.local/bin/vyssh"
rm -rf "$HOME/.vyssh-data"
rm -rf "$HOME/.vyssh"
```

Remove the VySSH installer line from `~/.bashrc` or `~/.zshrc` if it remains, then restart the terminal.

</details>

## License

Copyright 2026 Farel Alfareza.

Licensed under [Apache License 2.0](LICENSE).

---

<p align="center">
  <a href="https://github.com/fareldev-hub">GitHub</a> · <a href="https://fareldev.biz.id">Website</a> · <a href="https://www.npmjs.com/package/vyssh">npm</a>
  <br />
  Made by <a href="https://github.com/fareldev-hub">fareldev-hub</a>
</p>
