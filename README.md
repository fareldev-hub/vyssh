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
  <a href="https://cdn.jsdelivr.net/gh/fareldev-hub/vyssh@main/public/vyssh.mp4">
    <img src="public/thumbnail.png" width="92%" alt="Play the VySSH demo video with sound" />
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

## Use as a Node.js module

VySSH can be installed as a regular dependency and loaded from your own project with either CommonJS (`require`) or ES modules (`import`).

```bash
npm install vyssh
```

### CommonJS

```js
const vyssh = require("vyssh");

async function main() {
  // Start the dashboard/API server (default port comes from config, 3000 by default)
  const server = await vyssh.start({ port: 3000 });

  // Add an SSH host manually without using the dashboard
  const host = await vyssh.addHost(
    {
      label: "Production",
      SSH_HOST: "203.0.113.10",
      SSH_PORT: 22,
      SSH_USERNAME: "root",
      SSH_PASSWORD: "your-password",
      SSH_NO_AUTH: false
    },
    { connect: true }
  );
  console.log("Host ready:", host.id, host.label, host.status);

  // Add a key-based host without connecting immediately
  vyssh.addHost({
    label: "Staging",
    SSH_HOST: "staging.example.com",
    SSH_PORT: 22,
    SSH_USERNAME: "deploy",
    SSH_PRIVATE_KEY_PATH: "/home/me/.ssh/id_ed25519"
  });

  console.log("Listening at", server.url);

  // Stop the HTTP server and all SSH connections when done
  await server.close();
}

main().catch(console.error);
```

### ES Modules

```js
import vyssh, { startServer, addHost, runCli, paths } from "vyssh";

const server = await startServer({ port: 3000, autoConnect: false });
console.log(server.url, paths.dataDir);

await addHost({
  label: "Local",
  SSH_HOST: "127.0.0.1",
  SSH_PORT: 22,
  SSH_USERNAME: "root",
  SSH_NO_AUTH: true
});

// Run a CLI command programmatically (returns an exit code instead of exiting)
const code = await runCli(["status"]);
console.log("CLI exit code:", code);

await server.close();
```

### Server API

| Method | Description |
|---|---|
| `start(options)` / `startServer(options)` | Start the Express + WebSocket server and return `{ app, server, port, url, close }` |
| `stop(options)` / `stopServer(options)` | Stop the HTTP server, tunnels, and all SSH connections |
| `getApp()` | Get the Express app instance |
| `getServer()` | Get the Node.js HTTP server instance |
| `runCli(argv, options)` | Run a CLI command such as `["help"]`, `["status"]`, or `["start", "-b"]`. Set `options.exitProcess: true` to exit the process when finished |

`start()` options:

| Option | Type | Description |
|---|---|---|
| `port` | `number` | Port to listen on. Use `0` for a random free port. Defaults to config `PORT` (3000) |
| `host` | `string` | Optional bind address (for example `127.0.0.1`) |
| `autoConnect` | `boolean` | Connect saved SSH hosts automatically after listening. Defaults to `true` |

### Manual host API

| Method | Description |
|---|---|
| `addHost(host, options)` | Add a host and return its masked profile. Set `{ connect: true }` to connect immediately |
| `updateHost(id, patch, options)` | Update a host. Set `{ connect: true }` to reconnect after updating |
| `removeHost(id)` | Remove a host, stop its runtime processes, and close its terminal sessions |
| `setActiveHost(id)` | Set the active host used by the dashboard and default API calls |
| `connectHost(id)` / `disconnectHost(id)` | Start or stop the SSH connection for a host |
| `listHosts()` | List hosts with their connection status (credentials are masked) |
| `getHostStatus(id)` | Get connection status for a host, or the active host if `id` is omitted |
| `getHostManager()` | Access the underlying host manager instance |

Host object fields:

| Field | Description |
|---|---|
| `label` | Display name (optional, defaults to `host:port`) |
| `SSH_HOST` | Hostname or IP address (required) |
| `SSH_PORT` | SSH port (default `22`) |
| `SSH_USERNAME` | SSH username (required by the dashboard) |
| `SSH_PASSWORD` | Password authentication |
| `SSH_PRIVATE_KEY_PATH` | Path to a private key file on the local machine |
| `SSH_PRIVATE_KEY` | Private key contents |
| `SSH_NO_AUTH` | Set `true` to connect without password/key authentication |

### Configuration and paths

- Data is stored in `~/.vyssh-data` by default (`db.json`, `config.json`, `.env`, logs).
- Set `VYSSH_DATA_DIR` before loading `vyssh` to use a custom data directory.
- `vyssh.paths` exposes resolved paths such as `dataDir`, `db`, `config`, `log`, `pid`, and `env`.
- `vyssh.readConfig()` and `vyssh.writeConfig(config)` read and write the stored configuration.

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
