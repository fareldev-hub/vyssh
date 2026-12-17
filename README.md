<p align="center">
  <img src="public/banner.png" width="80%" alt="VySSH" />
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
  <a href="https://www.npmjs.com/package/vyssh">
    <img src="https://img.shields.io/badge/npm-vyssh-CB3837?style=for-the-badge&logo=npm&logoColor=white" alt="npm vyssh" />
  </a>
  <img src="https://img.shields.io/npm/dm/vyssh?style=for-the-badge&logo=npm&logoColor=white" alt="Monthly downloads" />
</p>

---

<p align="center">
  <a href="https://youtube.com/shorts/e6UXcWTDs4c?is=9BIRLkVZcm6l9ef1" target="_blank">
    <img src="public/thumbnail.png" alt="Putar Video Demo Vyssh" width="auto">
  </a>
</p>

**VySSH** is a locally running Node.js SSH dashboard and management console, accessible via `cmd vyssh`, that acts as a bridge between the local machine and remote SSH servers. Users can configure remote hosts through the CLI or web UI, while the local Express server manages SSH connections and acts as a proxy for all remote operations. The web UI never connects directly to remote servers; instead, all requests are handled through the local API and WebSocket. SSH credentials and the dashboard login password are stored locally in the `~/.vyssh-data/db.json` database with `0600` permissions, and connections automatically recover using exponential backoff with jitter.

---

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
To download this package you will be given 2 options, namely, download using curl or npm
For curl (github) :
```bash
curl -fsSL https://raw.githubusercontent.com/fareldev-hub/vyssh/main/install.sh | bash
```
NPM :
```bash
npm install -g vyssh
```

[![Architecture diagram of fareldev-hub/vyssh](https://gitdiagram.com/fareldev-hub/vyssh/diagram.png)](https://gitdiagram.com/fareldev-hub/vyssh?utm_source=readme&utm_medium=picture)

<p align="center">
  <a href="public/diagram.png">
    <img src="public/diagram.png" width="100%" alt="VySSH architecture diagram" />
  </a>
  <br/>
</p>

### Update

If you want to use github directly, please download it using the same command.
If you are using npm run the following command to update the package :
```bash
npm update -g vyssh
```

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

**3. Configure your SSH server** in the dashboard settings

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
---

## Uninstallation

### Option 1 — GitHub installer

```bash
vyssh uninstall
```

This single command will:

1. Stop all running VySSH server processes.
2. Delete the runtime data directory `~/.vyssh-data` (db.json, config.json, app.log, app.pid).
3. Remove the `vyssh` CLI wrapper, clean the PATH entry from `~/.bashrc`/`~/.zshrc`, and delete the project directory.

### Option 2 — npm

```bash
npm uninstall -g vyssh
```

Then remove the runtime data directory:

```bash
rm -rf "$HOME/.vyssh-data"
```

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

#### 3. Remove the data directory (database, logs, pid)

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

> **Warning:** Uninstallation permanently deletes the `~/.vyssh-data` directory and its `db.json` database. Back up your configuration before proceeding if you need it later. Node.js and npm will not be removed.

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
