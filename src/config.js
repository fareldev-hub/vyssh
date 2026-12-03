const fs = require("fs");
const path = require("path");

// Path relative to this file so it stays portable across Linux/Windows/WSL.
const CONFIG_FILE = path.join(__dirname, "../config.json");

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
  // Ports registered by the user via the "Add Port" feature (automatic public link)
  EXPOSED_PORTS: [],
  // Ngrok Authtoken for the tunnel in the Add Port feature
  NGROK_AUTHTOKEN: "",
  // Active tunnel state on the remote: [{ port, provider, url, pid, startedAt }]
  TUNNELS: []
};

const SENSITIVE_KEYS = ["SSH_PASSWORD", "SSH_PRIVATE_KEY", "SSH_PRIVATE_KEY_PATH", "ADMIN_API_KEY", "NGROK_AUTHTOKEN"];

// Value sent back from the UI when the field is already masked
const MASKED_PLACEHOLDER = "***";

// Legacy configuration format: { port, ssh: { host: "user@host", port, username, ... } }
// Converted to the new format so credentials are not lost (e.g. the Test connection button).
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

function readConfig() {
  try {
    const data = fs.readFileSync(CONFIG_FILE, "utf8");
    const raw = JSON.parse(data);
    const legacy = normalizeLegacyShape(raw);
    const parsed = legacy || raw;
    const merged = { ...DEFAULT_CONFIG };
    for (const key of Object.keys(parsed)) {
      if (Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG, key) && parsed[key] !== undefined) {
        merged[key] = parsed[key];
      }
    }
    // The legacy format is read in memory without overwriting the existing file.
    return merged;
  } catch (_) {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig(config) {
  const safe = { ...config };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(safe, null, 2), "utf8");
  try { fs.chmodSync(CONFIG_FILE, 0o600); } catch (_) {}
}

function maskConfig(config) {
  const masked = { ...config };
  for (const key of SENSITIVE_KEYS) {
    if (masked[key]) masked[key] = MASKED_PLACEHOLDER;
  }
  return masked;
}

// If the UI sends back an already-masked value, use the stored value.
function unmaskValue(incoming, saved) {
  if (incoming === MASKED_PLACEHOLDER) return saved;
  return incoming;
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

// config.json shape -> shape understood by SSHManager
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
  DEFAULT_CONFIG,
  SENSITIVE_KEYS,
  MASKED_PLACEHOLDER,
  readConfig,
  writeConfig,
  maskConfig,
  unmaskValue,
  validatePort,
  validateHost,
  validateUsername,
  sanitizeString,
  buildSshConfig,
  authMode,
  authModeLabel
};
