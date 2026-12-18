const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const dotenv = require("dotenv");
const { paths, ensureDataDir, migrateLegacyFiles } = require("./paths");
const { readSettings, writeSettings } = require("./db");




ensureDataDir();
migrateLegacyFiles();

const CONFIG_FILE = paths.config;
const DB_FILE = paths.db;
const ENV_FILE = paths.env;
const ENV_TYPES_FILE = paths.envTypes;

const DEFAULT_CONFIG = {
  PORT: 3000,
  SSH_HOST: "127.0.0.1",
  SSH_PORT: 22,
  SSH_USERNAME: "",
  SSH_PASSWORD: "",
  SSH_PRIVATE_KEY_PATH: "",
  SSH_PRIVATE_KEY: "",
  SSH_NO_AUTH: false,
  ADMIN_API_KEY: "",
  EXPOSED_PORTS: [],
  NGROK_AUTHTOKEN: "",
  TUNNELS: [],
  // Multi-SSH: an unlimited list of host profiles. Every profile uses the
  // same SSH_* keys as the legacy single-host settings, and the active
  // profile is mirrored back into those keys so the CLI keeps working.
  HOSTS: [],
  ACTIVE_HOST_ID: ""
};

const SENSITIVE_KEYS = ["SSH_PASSWORD", "SSH_PRIVATE_KEY", "SSH_PRIVATE_KEY_PATH", "ADMIN_API_KEY", "NGROK_AUTHTOKEN"];

// Keys that make up a single host profile.
const HOST_KEYS = ["SSH_HOST", "SSH_PORT", "SSH_USERNAME", "SSH_PASSWORD", "SSH_PRIVATE_KEY_PATH", "SSH_PRIVATE_KEY", "SSH_NO_AUTH"];
const HOST_SENSITIVE_KEYS = ["SSH_PASSWORD", "SSH_PRIVATE_KEY"];

const MASKED_PLACEHOLDER = "***";

function normalizeLegacyShape(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (raw.SSH_HOST !== undefined || raw.host !== undefined) return null;
  const ssh = raw.ssh && typeof raw.ssh === "object" ? raw.ssh : null;
  if (!ssh) return null;

  const hostRaw = String(ssh.host || "").trim();
  const at = hostRaw.lastIndexOf("@");
  return {
    PORT: raw.port,
    SSH_HOST: at > 0 ? hostRaw.slice(at + 1) : hostRaw,
    SSH_PORT: ssh.port,
    SSH_USERNAME: at > 0 ? hostRaw.slice(0, at) : ssh.username,
    SSH_PASSWORD: ssh.password,
    SSH_NO_AUTH: ssh.noAuth
  };
}

function readEnv() {
  try { return dotenv.parse(fs.readFileSync(ENV_FILE, "utf8")); } catch (_) { return {}; }
}

function readEnvTypes() {
  try { const t = JSON.parse(fs.readFileSync(ENV_TYPES_FILE, "utf8")); return (t && typeof t === "object" && !Array.isArray(t)) ? t : {}; } catch (_) { return {}; }
}

function readEnvList() {
  const types = readEnvTypes();
  return Object.entries(readEnv()).map(([key, value]) => ({ key, value, type: types[key] === "secret" ? "secret" : "config" }));
}

function writeEnv(entries) {
  ensureDataDir();
  const list = Array.isArray(entries) ? entries : Object.entries(entries || {});
  const seen = new Set();
  const lines = [];
  const types = {};
  for (const item of list) {
    const key = String(Array.isArray(item) ? item[0] : item.key || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const value = Array.isArray(item) ? item[1] : item.value;
    const type = Array.isArray(item) ? (item[2] && item[2].type) : item.type;
    types[key] = type === "secret" ? "secret" : "config";
    const safe = String(value === undefined || value === null ? "" : value).replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/"/g, '\\"');
    lines.push(`${key}="${safe}"`);
  }
  fs.writeFileSync(ENV_FILE, lines.join("\n") + (lines.length ? "\n" : ""), "utf8");
  try { fs.chmodSync(ENV_FILE, 0o600); } catch (_) {}
  try { fs.writeFileSync(ENV_TYPES_FILE, JSON.stringify(types, null, 2), "utf8"); fs.chmodSync(ENV_TYPES_FILE, 0o600); } catch (_) {}
  return readEnv();
}

function parseEnv(content) {
  return dotenv.parse(String(content || ""));
}

function readConfig() {
  try {
    const raw = readSettings();
    const legacy = normalizeLegacyShape(raw);
    const parsed = legacy || raw;
    const merged = { ...DEFAULT_CONFIG };
    for (const key of Object.keys(parsed)) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, key) && parsed[key] !== undefined) {
        merged[key] = parsed[key];
      }
    }
    return merged;
  } catch (_) {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig(config) {
  const safe = { ...config };
  writeSettings(safe);
  try { fs.chmodSync(DB_FILE, 0o600); } catch (_) {}
}

function maskConfig(config) {
  const masked = { ...config };
  for (const key of SENSITIVE_KEYS) {
    if (masked[key]) masked[key] = MASKED_PLACEHOLDER;
  }
  // Host profiles carry their own credentials.
  if (Array.isArray(masked.HOSTS)) masked.HOSTS = masked.HOSTS.map(maskHost);
  return masked;
}

function unmaskValue(incoming, saved) {
  if (incoming === MASKED_PLACEHOLDER) return saved;
  return incoming;
}

function newHostId() {
  return `h_${crypto.randomBytes(6).toString("hex")}`;
}

// Normalize one SSH host profile. Returns null when the profile cannot be
// used at all (no host / no username); everything else is kept so a user
// can store a profile before the credentials are known.
function normalizeHost(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const host = typeof raw.SSH_HOST === "string" ? raw.SSH_HOST.trim().slice(0, 255) : "";
  if (!host) return null;
  const username = typeof raw.SSH_USERNAME === "string" ? raw.SSH_USERNAME.trim().slice(0, 128) : "";
  const id = typeof raw.id === "string" && /^h_[A-Za-z0-9]{4,}$/.test(raw.id) ? raw.id : newHostId();
  const port = validatePort(raw.SSH_PORT) || 22;
  return {
    id,
    label: sanitizeString(String(raw.label || ""), 60) || `${host}:${port}`,
    SSH_HOST: host,
    SSH_PORT: port,
    SSH_USERNAME: username,
    SSH_PASSWORD: typeof raw.SSH_PASSWORD === "string" ? raw.SSH_PASSWORD : "",
    SSH_PRIVATE_KEY_PATH: typeof raw.SSH_PRIVATE_KEY_PATH === "string" ? raw.SSH_PRIVATE_KEY_PATH : "",
    SSH_PRIVATE_KEY: typeof raw.SSH_PRIVATE_KEY === "string" ? raw.SSH_PRIVATE_KEY : "",
    SSH_NO_AUTH: raw.SSH_NO_AUTH === true || raw.SSH_NO_AUTH === "true"
  };
}

function normalizeHosts(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const hosts = [];
  for (const raw of list) {
    const host = normalizeHost(raw);
    if (!host || seen.has(host.id)) continue;
    seen.add(host.id);
    hosts.push(host);
  }
  return hosts;
}

// Secrets never leave the server: the dashboard receives "***" instead.
function maskHost(host) {
  const masked = { ...host };
  for (const key of HOST_SENSITIVE_KEYS) {
    if (masked[key]) masked[key] = MASKED_PLACEHOLDER;
  }
  return masked;
}

function validatePort(value) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 1 && n <= 65535 ? n : null;
}

function validateHost(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 255) return null;
  const host = value.trim();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return host;
  const ipv4 = /^(\d{1,3}\.){3}\d{1,3}$/;
  if (ipv4.test(host)) {
    const parts = host.split(".");
    if (parts.every((p) => {
      const n = Number.parseInt(p, 10);
      return Number.isFinite(n) && n >= 0 && n <= 255;
    })) return host;
  }
  const hostname = /^[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?)*$/;
  if (hostname.test(host)) return host;
  return null;
}

function validateUsername(value) {
  if (typeof value !== "string") return null;
  const u = value.trim();
  if (u.length === 0 || u.length > 128) return null;
  if (/[;\|\&\$\<\>`\n\r]/.test(u)) return null;
  return u;
}

function sanitizeString(value, maxLen = 512) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLen);
}

function buildSshConfig(config) {
  return {
    host: validateHost(config.SSH_HOST) || "127.0.0.1",
    port: validatePort(config.SSH_PORT) || 22,
    username: validateUsername(config.SSH_USERNAME) || "",
    password: config.SSH_PASSWORD !== undefined ? config.SSH_PASSWORD : undefined,
    privateKeyPath: config.SSH_PRIVATE_KEY_PATH || undefined,
    privateKey: config.SSH_PRIVATE_KEY ? config.SSH_PRIVATE_KEY.replace(/\\n/g, "\n") : undefined,
    noAuth: config.SSH_NO_AUTH === true || config.SSH_NO_AUTH === "true",
    keepaliveIntervalMs: 10000,
    readyTimeoutMs: 20000,
    reconnectBaseMs: 3000,
    reconnectMaxMs: 30000,
    localForward: { enabled: false }
  };
}

function authMode(config) {
  if (config.SSH_PRIVATE_KEY || config.SSH_PRIVATE_KEY_PATH) return "private-key";
  if (config.SSH_PASSWORD) return "password";
  if (config.SSH_NO_AUTH === true || config.SSH_NO_AUTH === "true") return "no-auth";
  return "none";
}

function authModeLabel(mode) {
  const labels = {
    "private-key": "Private Key",
    "password": "Password",
    "no-auth": "No Auth (token)",
    "none": "Not configured"
  };
  return labels[mode] || mode;
}

module.exports = {
  CONFIG_FILE,
  DB_FILE,
  DEFAULT_CONFIG,
  SENSITIVE_KEYS,
  HOST_KEYS,
  HOST_SENSITIVE_KEYS,
  MASKED_PLACEHOLDER,
  readConfig,
  writeConfig,
  readEnv,
  readEnvList,
  writeEnv,
  parseEnv,
  maskConfig,
  unmaskValue,
  newHostId,
  normalizeHost,
  normalizeHosts,
  maskHost,
  validatePort,
  validateHost,
  validateUsername,
  sanitizeString,
  buildSshConfig,
  authMode,
  authModeLabel
};
