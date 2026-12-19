"use strict";

const pkg = require("../package.json");
const { paths } = require("./paths");
const { readConfig, writeConfig, maskHost } = require("./config");

function getServerModule() {
  return require("./server");
}

async function startServer(options = {}) {
  return getServerModule().startServer(options);
}

async function stopServer(options = {}) {
  return getServerModule().stopServer(options);
}

function getApp() {
  return getServerModule().app;
}

function getServer() {
  return getServerModule().server;
}

function getHostManager() {
  return getServerModule().hostManager;
}

function listHosts() {
  return getHostManager().statuses();
}

function getHostStatus(id) {
  const manager = getHostManager();
  const entry = manager.entry(id);
  if (id && !entry) throw new Error("Host not found");
  return entry ? entry.ssh.getStatus() : manager.activeStatus();
}

async function addHost(input, options = {}) {
  const server = getServerModule();
  const host = server.hostManager.add(input);
  try { server.rebindPendingTerminalSessions(); } catch (_) {}
  const safe = maskHost(host);
  if (!options.connect) return safe;
  const result = await server.hostManager.start(host.id).catch((error) => ({
    ok: false,
    message: error && error.message ? error.message : "Failed to connect host"
  }));
  return {
    ...safe,
    connected: Boolean(result && result.ok),
    status: result && result.ok ? "connected" : "disconnected",
    ...(result && result.message ? { message: result.message } : {})
  };
}

async function updateHost(id, patch, options = {}) {
  const server = getServerModule();
  const host = server.hostManager.update(id, patch);
  try { server.rebindPendingTerminalSessions(); } catch (_) {}
  if (options.connect) {
    await server.hostManager.reconnect(host.id).catch(() => null);
  }
  return maskHost(host);
}

async function removeHost(id) {
  const server = getServerModule();
  const host = server.hostManager.remove(id);
  try { await server.runtimeManager.closeHost(host.id); } catch (_) {}
  try {
    if (typeof server.closeTerminalSessionsOfHost === "function") {
      server.closeTerminalSessionsOfHost(host.id);
    }
  } catch (_) {}
  return maskHost(host);
}

function setActiveHost(id) {
  const manager = getHostManager();
  const host = manager.setActive(id);
  return { ...maskHost(host), activeHostId: manager.getActiveId() };
}

async function connectHost(id) {
  return getHostManager().start(id);
}

async function disconnectHost(id) {
  const manager = getHostManager();
  await manager.stop(id);
  return getHostStatus(id);
}

async function runCli(argv = [], options = {}) {
  return require("./cli").runCli(argv, options);
}

module.exports = {
  name: pkg.name,
  version: pkg.version,
  start: startServer,
  startServer,
  stop: stopServer,
  stopServer,
  runCli,
  cli: runCli,
  addHost,
  updateHost,
  removeHost,
  setActiveHost,
  connectHost,
  disconnectHost,
  listHosts,
  getHostStatus,
  getHostManager,
  getApp,
  getServer,
  readConfig,
  writeConfig,
  get paths() {
    return paths;
  },
  get app() {
    return getServerModule().app;
  },
  get server() {
    return getServerModule().server;
  },
  get hostManager() {
    return getServerModule().hostManager;
  }
};
