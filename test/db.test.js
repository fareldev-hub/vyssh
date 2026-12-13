"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vyssh-db-"));
process.env.VYSSH_DATA_DIR = dataDir;

// A legacy config.json must be imported into the new db.json on first run.
fs.writeFileSync(
  path.join(dataDir, "config.json"),
  JSON.stringify({ PORT: 4321, SSH_HOST: "legacy.example", SSH_USERNAME: "legacy" }),
  "utf8"
);

const { paths, ensureDataDir } = require("../src/paths");
const { readDb, readSettings, writeSettings, readSecurity, writeSecurity, verifyAppPassword } = require("../src/db");

test.after(() => {
  try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (_) {}
});

test("db.json is created in the data directory", () => {
  ensureDataDir();
  const db = readDb();
  assert.ok(fs.existsSync(paths.db));
  assert.equal(db.version, 1);
  assert.equal(db.settings.PORT, 4321);
  assert.equal(db.settings.SSH_HOST, "legacy.example");
});

test("settings are persisted and survive a reload", () => {
  writeSettings({ ...readSettings(), SSH_HOST: "saved.example", SSH_PASSWORD: "secret" });
  const settings = readSettings();
  assert.equal(settings.SSH_HOST, "saved.example");
  assert.equal(settings.SSH_PASSWORD, "secret");
  assert.equal(JSON.parse(fs.readFileSync(paths.db, "utf8")).settings.SSH_HOST, "saved.example");
});

test("security settings are stored in the same database", () => {
  writeSecurity({ requireLogin: true, password: "hunter2" });
  const security = readSecurity();
  assert.equal(security.requireLogin, true);
  assert.equal(security.password, "hunter2");

  const raw = JSON.parse(fs.readFileSync(paths.db, "utf8"));
  assert.equal(raw.security.requireLogin, true);
  assert.equal(raw.security.password, "hunter2");
  assert.equal(raw.settings.SSH_HOST, "saved.example");
});

test("login password verification", () => {
  assert.equal(verifyAppPassword("hunter2"), true);
  assert.equal(verifyAppPassword("wrong"), false);
  assert.equal(verifyAppPassword(""), false);
});

test("empty password falls back to the default 123456", () => {
  writeSecurity({ requireLogin: true, password: "" });
  assert.equal(verifyAppPassword("123456"), true);
  assert.equal(verifyAppPassword("nope"), false);
});
