"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vyssh-library-"));
process.env.VYSSH_DATA_DIR = dataDir;

const vyssh = require("../src/index.js");

test.after(async () => {
  try {
    await vyssh.stop();
  } catch (_) {}
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
});

test("package exports a CommonJS library API", () => {
  assert.equal(vyssh.name, "vyssh");
  assert.match(vyssh.version, /^\d+\.\d+\.\d+/);
  for (const key of [
    "start",
    "startServer",
    "stop",
    "stopServer",
    "runCli",
    "addHost",
    "updateHost",
    "removeHost",
    "setActiveHost",
    "connectHost",
    "disconnectHost",
    "listHosts",
    "getHostStatus",
    "readConfig",
    "writeConfig",
    "paths"
  ]) {
    assert.ok(vyssh[key] !== undefined, `missing export ${key}`);
  }
  assert.equal(vyssh.paths.dataDir, dataDir);
});

test("package exports ES module bindings", async () => {
  const esm = await import("../src/index.mjs");
  assert.equal(esm.default.name, "vyssh");
  assert.equal(esm.name, "vyssh");
  assert.equal(esm.start, esm.default.start);
  assert.equal(typeof esm.addHost, "function");
  assert.equal(typeof esm.runCli, "function");
});

test("library can manage hosts manually and start/stop the server", async () => {
  const host = await vyssh.addHost({
    label: "Demo",
    SSH_HOST: "127.0.0.1",
    SSH_PORT: 22,
    SSH_USERNAME: "root",
    SSH_NO_AUTH: true
  });
  assert.match(host.id, /^h_/);
  assert.equal(host.label, "Demo");
  assert.equal(host.SSH_PASSWORD, "");

  const updated = await vyssh.updateHost(host.id, { label: "Demo Updated" });
  assert.equal(updated.label, "Demo Updated");

  const active = vyssh.setActiveHost(host.id);
  assert.equal(active.activeHostId, host.id);
  assert.equal(vyssh.listHosts().length, 1);
  assert.equal(vyssh.getHostStatus(host.id).status, "disconnected");

  const info = await vyssh.start({ port: 0, host: "127.0.0.1", autoConnect: false });
  assert.ok(info.port > 0);
  assert.equal(info.url, `http://localhost:${info.port}`);
  assert.equal(info.app, vyssh.getApp());
  assert.equal(info.server, vyssh.getServer());

  const res = await fetch(`${info.url}/login`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<html/i);

  await info.close();
  assert.equal(vyssh.getServer().listening, false);

  const removed = await vyssh.removeHost(host.id);
  assert.equal(removed.id, host.id);
  assert.equal(vyssh.listHosts().length, 0);
});

test("runCli can execute commands without exiting the process", async () => {
  const code = await vyssh.runCli(["version"]);
  assert.equal(code, 0);
});
