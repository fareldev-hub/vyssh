"use strict";

const crypto = require("crypto");
const fs = require("fs");
const { paths, ensureDataDir } = require("./paths");

// Single JSON database for the dashboard. It keeps the app settings and the
// login security configuration in one place so both survive restarts and are
// shared between every browser (not just the one that saved them).
const DB_FILE = paths.db;
const DB_VERSION = 1;

const APP_PASSWORD_DEFAULT = "123456";

// First-run default: the login gate is already ON and the empty password
// means "use APP_PASSWORD_DEFAULT" until the user picks their own.
function defaultSecurity() {
  return { requireLogin: true, password: "" };
}

function readLegacyConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(paths.config, "utf8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch (_) {
    return {};
  }
}

function normalizeDb(raw) {
  const security = raw && raw.security && typeof raw.security === "object" && !Array.isArray(raw.security)
    ? raw.security
    : {};
  const settings = raw && raw.settings && typeof raw.settings === "object" && !Array.isArray(raw.settings)
    ? raw.settings
    : {};
  const defaults = defaultSecurity();
  return {
    version: DB_VERSION,
    security: {
      ...defaults,
      // An explicitly stored value always wins; only a missing key falls back
      // to the default so a brand-new database starts with login required.
      requireLogin: security.requireLogin === undefined ? defaults.requireLogin : security.requireLogin === true,
      password: typeof security.password === "string" ? security.password : defaults.password
    },
    settings
  };
}

function writeDb(db) {
  ensureDataDir();
  const safe = normalizeDb(db);
  const tmp = `${DB_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(safe, null, 2) + "\n", "utf8");
  try { fs.chmodSync(tmp, 0o600); } catch (_) {}
  fs.renameSync(tmp, DB_FILE);
  return safe;
}

function readDb() {
  ensureDataDir();
  try {
    return normalizeDb(JSON.parse(fs.readFileSync(DB_FILE, "utf8")));
  } catch (_) {
    // First run (or a broken file): import the old config.json so existing
    // users keep their SSH settings, then start the new database.
    const db = normalizeDb({ settings: readLegacyConfig() });
    try { return writeDb(db); } catch (_) { return db; }
  }
}

function updateDb(mutator) {
  const db = readDb();
  if (typeof mutator === "function") mutator(db);
  return writeDb(db);
}

function readSettings() {
  return readDb().settings;
}

function writeSettings(settings) {
  return updateDb((db) => {
    db.settings = settings && typeof settings === "object" && !Array.isArray(settings) ? settings : {};
  }).settings;
}

function readSecurity() {
  return readDb().security;
}

function writeSecurity(patch) {
  return updateDb((db) => {
    const next = { ...db.security, ...(patch && typeof patch === "object" ? patch : {}) };
    db.security = {
      requireLogin: next.requireLogin === true,
      password: typeof next.password === "string" ? next.password : db.security.password
    };
  }).security;
}

function verifyAppPassword(input) {
  const stored = readSecurity().password || APP_PASSWORD_DEFAULT;
  const a = Buffer.from(String(input === undefined || input === null ? "" : input));
  const b = Buffer.from(stored);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = {
  DB_FILE,
  DB_VERSION,
  APP_PASSWORD_DEFAULT,
  readDb,
  writeDb,
  updateDb,
  readSettings,
  writeSettings,
  readSecurity,
  writeSecurity,
  verifyAppPassword
};
