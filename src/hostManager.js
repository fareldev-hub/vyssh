"use strict";

// Multi-SSH registry. Every host profile in settings.HOSTS gets its own
// SSHManager + TunnelManager, so several servers can stay connected at the
// same time. Requests pick a host with ?hostId= / body.hostId; when no host
// is given the active profile is used (that is what the dashboard header
// dropdown switches).
//
// The active profile is always mirrored back into the legacy SSH_* settings
// keys so `vyssh monitor` (CLI) and older code paths keep working.

const SSHManager = require("./sshManager");
const TunnelManager = require("./tunnelManager");
const {
  readConfig,
  writeConfig,
  buildSshConfig,
  authMode,
  normalizeHost,
  normalizeHosts,
  newHostId,
  maskHost,
  unmaskValue,
  HOST_KEYS,
  HOST_SENSITIVE_KEYS,
} = require("./config");

class HostManager {
  constructor(logger = console) {
    this.logger = logger;
    this.entries = new Map();
    this.sync();
  }

  // --- persistence -------------------------------------------------------

  list() {
    return normalizeHosts(readConfig().HOSTS);
  }

  getActiveId() {
    const hosts = this.list();
    if (!hosts.length) return "";
    const saved = readConfig().ACTIVE_HOST_ID;
    return hosts.some((host) => host.id === saved) ? saved : hosts[0].id;
  }

  _persist(hosts, activeId) {
    const cfg = readConfig();
    cfg.HOSTS = hosts;
    cfg.ACTIVE_HOST_ID = activeId || "";
    const active = hosts.find((host) => host.id === cfg.ACTIVE_HOST_ID) || hosts[0] || null;
    if (active) {
      for (const key of HOST_KEYS) cfg[key] = active[key];
    } else {
      // No host left: the CLI must not keep a stale connection around.
      cfg.SSH_HOST = "";
      cfg.SSH_PORT = 22;
      cfg.SSH_USERNAME = "";
      cfg.SSH_PASSWORD = "";
      cfg.SSH_PRIVATE_KEY_PATH = "";
      cfg.SSH_PRIVATE_KEY = "";
      cfg.SSH_NO_AUTH = false;
    }
    writeConfig(cfg);
  }

  // Rebuild the connection pool from the settings stored on disk. Safe to
  // call at any time: existing SSHManager instances are reused (so open
  // terminal sessions survive a credential edit) and deleted hosts are
  // disconnected.
  sync() {
    const cfg = readConfig();
    let hosts = normalizeHosts(cfg.HOSTS);
    let changed = !Array.isArray(cfg.HOSTS) || cfg.HOSTS.length !== hosts.length;

    // First run with the old single-host settings: turn them into a profile.
    if (!hosts.length && (cfg.SSH_HOST || cfg.SSH_USERNAME)) {
      const migrated = normalizeHost({
        id: newHostId(),
        label: "Primary server",
        SSH_HOST: cfg.SSH_HOST,
        SSH_PORT: cfg.SSH_PORT,
        SSH_USERNAME: cfg.SSH_USERNAME,
        SSH_PASSWORD: cfg.SSH_PASSWORD,
        SSH_PRIVATE_KEY_PATH: cfg.SSH_PRIVATE_KEY_PATH,
        SSH_PRIVATE_KEY: cfg.SSH_PRIVATE_KEY,
        SSH_NO_AUTH: cfg.SSH_NO_AUTH,
      });
      if (migrated && migrated.SSH_USERNAME) {
        hosts = [migrated];
        changed = true;
      }
    }

    const seen = new Set();
    for (const host of hosts) {
      seen.add(host.id);
      const entry = this.entries.get(host.id);
      if (entry) {
        entry.host = host;
        entry.ssh.updateConfig(buildSshConfig(host));
      } else {
        const ssh = new SSHManager(buildSshConfig(host), this.logger);
        this.entries.set(host.id, {
          id: host.id,
          host,
          ssh,
          tunnels: new TunnelManager(ssh, this.logger),
        });
      }
    }

    for (const [id, entry] of Array.from(this.entries)) {
      if (seen.has(id)) continue;
      this.entries.delete(id);
      Promise.resolve()
        .then(() => entry.ssh.stop())
        .catch(() => {});
    }

    if (changed) {
      try {
        this._persist(hosts, this.getActiveId());
      } catch (_) {
        /* read-only data dir: keep running from memory */
      }
    }
    return hosts;
  }

  // --- lookup ------------------------------------------------------------

  resolveId(id) {
    const hosts = this.list();
    if (!hosts.length) return "";
    const wanted = id ? String(id) : "";
    if (wanted && hosts.some((host) => host.id === wanted)) return wanted;
    const active = this.getActiveId();
    return active || hosts[0].id;
  }

  entry(id) {
    const resolved = this.resolveId(id);
    return resolved ? this.entries.get(resolved) || null : null;
  }

  requestHostId(req) {
    if (!req) return "";
    const fromQuery = req.query && req.query.hostId;
    const fromBody = req.body && req.body.hostId;
    const fromHeader = req.headers && req.headers["x-vyssh-host"];
    return String(fromQuery || fromBody || fromHeader || "");
  }

  sshFor(req) {
    const entry = this.entry(this.requestHostId(req));
    if (!entry) throw new Error("SSH not connected");
    return entry.ssh;
  }

  tunnelsFor(req) {
    const entry = this.entry(this.requestHostId(req));
    if (!entry) throw new Error("SSH not connected");
    return entry.tunnels;
  }

  hostIdFor(req) {
    return this.resolveId(this.requestHostId(req));
  }

  // Placeholder used by terminal sessions when no host exists yet: the
  // WebSocket layer reports "not connected" instead of crashing.
  stubSsh() {
    return {
      getStatus: () => ({
        status: "disconnected",
        sshHost: "",
        sshPort: 22,
        sshUsername: "",
        connectedAt: null,
        lastError: "No SSH host configured",
      }),
      openShell: () => Promise.reject(new Error("SSH not connected")),
      getSFTP: () => Promise.reject(new Error("SSH not connected")),
      findShellPids: async () => [],
      exec: async () => {
        throw new Error("SSH not connected");
      },
      ensureConnected: () => {
        throw new Error("SSH not connected");
      },
    };
  }

  // --- status ------------------------------------------------------------

  statuses() {
    const activeId = this.getActiveId();
    return this.list().map((host) => {
      const entry = this.entries.get(host.id);
      const status = entry ? entry.ssh.getStatus() : { status: "disconnected" };
      return {
        ...maskHost(host),
        authMode: authMode(host),
        configured: Boolean(host.SSH_HOST && host.SSH_USERNAME),
        status: status.status || "disconnected",
        connectedAt: status.connectedAt || null,
        lastError: status.lastError || null,
        active: host.id === activeId,
      };
    });
  }

  activeStatus() {
    const activeId = this.getActiveId();
    const entry = activeId ? this.entries.get(activeId) : null;
    if (entry) return entry.ssh.getStatus();
    // No host at all: keep the historical "not configured" shape.
    return {
      status: "disconnected",
      connectedAt: null,
      lastError: null,
      reconnectAttempt: 0,
      sshHost: "",
      sshPort: 22,
      sshUsername: "",
      localForwardEnabled: false,
      localForward: null,
    };
  }

  // --- lifecycle ---------------------------------------------------------

  async start(id) {
    const entry = this.entry(id);
    if (!entry) throw new Error("No SSH host configured");
    return entry.ssh.start();
  }

  async stop(id) {
    const entry = this.entry(id);
    if (!entry) return;
    await entry.ssh.stop();
  }

  async reconnect(id) {
    const entry = this.entry(id);
    if (!entry) throw new Error("No SSH host configured");
    await entry.ssh.stop();
    return entry.ssh.start();
  }

  async startAll() {
    const entries = Array.from(this.entries.values());
    await Promise.all(
      entries.map((entry) =>
        entry.ssh.start().catch((err) => {
          this.logger.error(`[SSH] ${entry.host.label} failed to start:`, err.message);
        })
      )
    );
  }

  async stopAll() {
    const entries = Array.from(this.entries.values());
    await Promise.all(
      entries.map((entry) =>
        entry.ssh.stop().catch(() => {})
      )
    );
  }

  // --- CRUD --------------------------------------------------------------

  add(raw) {
    const source = { ...(raw && typeof raw === "object" ? raw : {}) };
    delete source.id;
    const host = normalizeHost(source);
    if (!host) throw new Error("Host and username are required");
    const hosts = this.list();
    hosts.push(host);
    this._persist(hosts, this.getActiveId() || host.id);
    this.sync();
    return host;
  }

  update(id, patch) {
    const hosts = this.list();
    const index = hosts.findIndex((host) => host.id === id);
    if (index < 0) throw new Error("Host not found");
    const current = hosts[index];
    const incoming = patch && typeof patch === "object" ? patch : {};
    const merged = { ...current, ...incoming, id: current.id };
    for (const key of HOST_SENSITIVE_KEYS) {
      if (incoming[key] !== undefined) merged[key] = unmaskValue(incoming[key], current[key]);
    }
    const host = normalizeHost(merged);
    if (!host) throw new Error("Host and username are required");
    hosts[index] = host;
    const activeId = this.getActiveId();
    this._persist(hosts, activeId);
    this.sync();
    return host;
  }

  remove(id) {
    const hosts = this.list();
    const target = hosts.find((host) => host.id === id);
    if (!target) throw new Error("Host not found");
    const remaining = hosts.filter((host) => host.id !== id);
    const activeId = this.getActiveId();
    this._persist(remaining, remaining.some((host) => host.id === activeId) ? activeId : remaining[0]?.id || "");
    this.sync();
    return target;
  }

  setActive(id) {
    const hosts = this.list();
    const target = hosts.find((host) => host.id === id);
    if (!target) throw new Error("Host not found");
    this._persist(hosts, target.id);
    this.sync();
    return target;
  }
}

module.exports = HostManager;
