const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const dns = require("dns").promises;
const express = require("express");
const pkg = require("../package.json");
const multer = require("multer");
const { WebSocket, WebSocketServer } = require("ws");
const TerminalSession = require("./terminalSession");
const { RuntimeManager, RUNTIMES } = require("./runtimeManager");
const { parseActiveSshSessions } = require("./sshAccess");
const HostManager = require("./hostManager");
const ProjectTunnelManager = require("./projectTunnelManager");
const { removePortRegistration } = require("./portRegistry");

const {
  DEFAULT_CONFIG,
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
  maskHost,
  HOST_KEYS,
  readEnv,
  readEnvList,
  writeEnv,
  parseEnv,
} = require("./config");
const { testSshConnection } = require("./sshTester");
const { paths, ensureDataDir } = require("./paths");
const { readSecurity, writeSecurity, verifyAppPassword } = require("./db");
const metrics = require("./metrics");

ensureDataDir();
const LOG_FILE = paths.log;

function isSafeRelativePath(input) {
  if (typeof input !== "string" || input.length === 0) return false;
  const trimmed = input.trim();
  if (trimmed === "." || trimmed === "/") return true;
  if (trimmed.includes("..")) return false;
  if (trimmed.startsWith("/") && trimmed !== "/") return false;
  const resolved = path.posix.resolve("/", trimmed);
  return resolved === "/" || resolved.startsWith("/");
}

function normalizeRemotePath(input) {
  if (!input || typeof input !== "string") return ".";
  let p = input.trim();
  if (!p || p === ".") return ".";
  p = path.posix.normalize(p);
  if (p.includes("..")) return null;
  return p;
}

const config = readConfig();
const appPort = validatePort(config.PORT) || 3000;
let activePort = appPort;

const sshConfig = buildSshConfig(config);

const app = express();
app.use(express.json({ limit: "100kb" }));
app.use((req, res, next) => {
  res.removeHeader("X-Powered-By");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");

  res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline' https:; script-src 'self' 'unsafe-inline' https:; connect-src 'self' ws: wss: https://registry.npmjs.org https:; img-src 'self' data: https:; font-src 'self' https:;");
  next();
});

const SESSION_COOKIE = "vyssh_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const loginSessions = new Map();

const AUTH_EXEMPT_PATHS = new Set([
  "/login",
  "/login.html",
  "/favicon.svg",
  "/404",
  "/404.html",
  "/health",
  "/api/login",
  "/api/security/state"
]);

function isAuthExempt(reqPath) {
  return AUTH_EXEMPT_PATHS.has(reqPath) || reqPath.startsWith("/wp/");
}

function parseCookies(header) {
  const cookies = {};
  String(header || "").split(";").forEach((part) => {
    const index = part.indexOf("=");
    if (index < 0) return;
    const key = part.slice(0, index).trim();
    if (!key) return;
    try { cookies[key] = decodeURIComponent(part.slice(index + 1).trim()); } catch (_) { cookies[key] = part.slice(index + 1).trim(); }
  });
  return cookies;
}

function pruneLoginSessions() {
  const now = Date.now();
  for (const [token, expiresAt] of loginSessions) {
    if (expiresAt <= now) loginSessions.delete(token);
  }
}

function hasValidSession(req) {
  pruneLoginSessions();
  const token = parseCookies(req.headers && req.headers.cookie)[SESSION_COOKIE];
  if (!token) return false;
  const expiresAt = loginSessions.get(token);
  if (!expiresAt || expiresAt <= Date.now()) {
    loginSessions.delete(token);
    return false;
  }
  return true;
}

function createLoginSession(req, res) {
  pruneLoginSessions();
  const token = crypto.randomBytes(32).toString("hex");
  loginSessions.set(token, Date.now() + SESSION_TTL_MS);
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: req.secure
  });
  return token;
}

function clearLoginSessions(res) {
  loginSessions.clear();
  if (res) res.clearCookie(SESSION_COOKIE, { path: "/" });
}

app.use((req, res, next) => {
  let security;
  try { security = readSecurity(); } catch (_) { return next(); }
  if (!security.requireLogin) return next();
  if (isAuthExempt(req.path)) return next();
  if (hasValidSession(req)) return next();
  const wantsHtml = req.method === "GET" && /text\/html/i.test(req.headers.accept || "");
  if (wantsHtml) {
    res.setHeader("Cache-Control", "no-store");
    return res.redirect(302, "/login");
  }
  return res.status(401).json({ ok: false, message: "Authentication required" });
});

function servePage(file) {
  return (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(path.join(__dirname, "../public", file));
  };
}

app.get("/changelog", servePage("changelog.html"));
app.get(["/geodash", "/desktop", "/files", "/logs", "/settings", "/env", "/ports"], servePage("index.html"));
app.get("/login", servePage("login.html"));
app.get("/404", servePage("404.html"));
app.get("/about", servePage("about.html"));

app.get("/changelog.html", (_req, res) => res.redirect(302, "/changelog"));
app.get("/login.html", (_req, res) => res.redirect(302, "/login"));
app.get("/404.html", (_req, res) => res.redirect(302, "/404"));
app.get("/about.html", (_req, res) => res.redirect(302, "/about"));
app.get("/index.html", (_req, res) => res.redirect(302, "/"));

app.use(express.static(path.join(__dirname, "../public")));

const hostManager = new HostManager(console);
const projectTunnelManager = new ProjectTunnelManager(console);
const runtimeManager = new RuntimeManager();

function sshFor(req) {
  return hostManager.sshFor(req);
}

function tunnelsFor(req) {
  return hostManager.tunnelsFor(req);
}

function hostIdFor(req) {
  return hostManager.hostIdFor(req);
}

function readTunnels() {
  const list = readConfig().TUNNELS;
  return Array.isArray(list) ? list : [];
}

function saveTunnels(list) {
  const cfg = readConfig();
  cfg.TUNNELS = Array.isArray(list) ? list : [];
  writeConfig(cfg);
}

const rateMap = new Map();
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX = 100;

const RATE_LIMIT_EXEMPT_PATHS = new Set(["/private/web.js"]);

function rateLimiter(req, res, next) {
  if (RATE_LIMIT_EXEMPT_PATHS.has(req.path)) return next();
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const now = Date.now();
  if (!rateMap.has(ip)) rateMap.set(ip, []);
  const times = rateMap.get(ip).filter((t) => now - t < RATE_WINDOW_MS);
  if (times.length >= RATE_MAX) {
    return res.status(429).json({ ok: false, message: "Too many requests, try again later" });
  }
  times.push(now);
  rateMap.set(ip, times);
  next();
}

function requireAuth(req, res, next) {
  const apiKey = config.ADMIN_API_KEY;
  if (!apiKey) return next();
  const provided = req.headers["x-api-key"] || req.query.api_key || "";
  if (provided !== apiKey) {
    return res.status(401).json({ ok: false, message: "Authentication required" });
  }
  next();
}

app.use(rateLimiter);

app.get("/private/web.js", (req, res) => {
  if (req.get("X-VySSH-Web") !== "1") {
    res.setHeader("Cache-Control", "no-store");
    return res.redirect(302, "/404");
  }
  res.setHeader("Cache-Control", "no-store");
  res.type("application/javascript");
  res.sendFile(path.join(__dirname, "../private/web.js"));
});

app.get("/api/version", (_req, res) => {
  res.json({ ok: true, version: pkg.version, name: pkg.name });
});

const UPDATE_PACKAGES = ["vyssh"];
const UPDATE_CHECK_TTL_MS = 10 * 60 * 1000;
let updateCheckCache = null;

async function fetchNpmPackageInfo(packageName) {
  try {
    const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000)
    });
    if (!res.ok) return null;
    const doc = await res.json();
    const latest = (doc["dist-tags"] && doc["dist-tags"].latest) || null;
    const times = doc.time || {};

    const unpublished = new Set((times.unpublished && times.unpublished.versions) || []);
    const versions = Object.keys(doc.versions || {})
      .filter((version) => !unpublished.has(version))
      .map((version) => ({ version, date: times[version] || null }))
      .sort((a, b) => {
        const ta = a.date ? Date.parse(a.date) : 0;
        const tb = b.date ? Date.parse(b.date) : 0;
        if (tb !== ta) return tb - ta;
        return b.version.localeCompare(a.version, undefined, { numeric: true });
      });
    const safeLatest = latest && !unpublished.has(latest) ? latest : null;
    if (!safeLatest && versions.length === 0) return null;
    return { latest: safeLatest || versions[0].version, versions };
  } catch (_) {
    return null;
  }
}

app.get("/api/update-check", async (_req, res) => {
  const current = pkg.version;
  if (updateCheckCache && Date.now() - updateCheckCache.at < UPDATE_CHECK_TTL_MS) {
    return res.json({ ok: true, current, ...updateCheckCache, cached: true });
  }

  let latest = null;
  let usedPackage = "";
  let versions = [];
  for (const name of UPDATE_PACKAGES) {
    const info = await fetchNpmPackageInfo(name);
    if (info) {
      latest = info.latest;
      versions = info.versions;
      usedPackage = name;
      break;
    }
  }

  updateCheckCache = { latest, package: usedPackage, versions };
  res.json({ ok: true, current, latest, package: usedPackage, versions, cached: false });
});

app.get("/health", (_req, res) => {
  const status = hostManager.activeStatus();
  const ok = status.status === "connected";
  res.status(ok ? 200 : 503).json({
    ok,
    service: "vyssh",
    timestamp: new Date().toISOString(),
    ssh: status,
    hosts: hostManager.statuses().map((h) => ({ id: h.id, label: h.label, status: h.status, active: h.active }))
  });
});

app.get("/ssh/status", (req, res) => {
  const entry = hostManager.entry(hostManager.requestHostId(req));
  const status = entry ? entry.ssh.getStatus() : hostManager.activeStatus();
  const statusHostId = entry ? entry.id : "";
  if (status && typeof status.status === "string") metrics.pushSignal(statusHostId, status.status);
  res.json({
    ...status,
    hostId: statusHostId,
    history: metrics.history(statusHostId),
    hosts: hostManager.statuses()
  });
});

app.get("/api/logs", requireAuth, (req, res) => {
  const limit = Math.max(1, Math.min(500, Number.parseInt(req.query.lines, 10) || 200));
  let text = "";
  let fd = null;
  try {
    fd = fs.openSync(LOG_FILE, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 65536);
    const buf = Buffer.alloc(len);
    if (len > 0) fs.readSync(fd, buf, 0, len, size - len);
    text = buf.toString("utf8");
  } catch (_) {

  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }

  const lines = text.split(/\r?\n/).filter(Boolean).slice(-limit).map((raw, i) => {
    const clean = raw.replace(/\u001b\[[0-9;]*m/g, "").trimEnd();
    const lower = clean.toLowerCase();
    let level = "info";
    if (/error|fail|fatal|exception|failed/.test(lower)) level = "error";
    else if (/warn|warning|caution/.test(lower)) level = "warn";
    else if (/\[ok\]|success|succeeded|connected/.test(lower)) level = "ok";
    const tag = clean.match(/^\[([^\]]{1,12})\]/);
    const time = clean.match(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2})?/);
    return { n: i + 1, raw: clean, level, tag: tag ? tag[1] : "", time: time ? time[0] : "" };
  });

  const bucketCount = 24;
  const buckets = Array.from({ length: bucketCount }, () => ({ total: 0, error: 0 }));
  lines.forEach((line, i) => {
    const idx = Math.min(bucketCount - 1, Math.floor((i / Math.max(1, lines.length)) * bucketCount));
    buckets[idx].total += 1;
    if (line.level === "error") buckets[idx].error += 1;
  });

  res.json({
    ok: true,
    file: path.basename(LOG_FILE),
    total: lines.length,
    lines,
    buckets
  });
});

app.post("/api/logs/clear", requireAuth, (_req, res) => {
  try {
    fs.writeFileSync(LOG_FILE, "", "utf8");
    try { fs.chmodSync(LOG_FILE, 0o600); } catch (_) {}
    res.json({ ok: true, message: "Logs cleared successfully" });
  } catch (err) {
    const message = err && err.message ? err.message : "Failed to clear logs";
    res.status(500).json({ ok: false, message });
  }
});

app.post("/ssh/reconnect", requireAuth, async (req, res) => {
  try {
    const result = await hostManager.reconnect(hostManager.requestHostId(req));
    const status = hostManager.entry(hostManager.requestHostId(req)).ssh.getStatus();
    res.json({
      ok: !!result.ok,
      message: result.ok ? "SSH connected" : "Failed to connect SSH",
      status
    });
  } catch (err) {
    const entry = hostManager.entry(hostManager.requestHostId(req));
    res.status(500).json({ ok: false, message: "Failed to reconnect SSH", status: entry ? entry.ssh.getStatus() : hostManager.activeStatus() });
  }
});

app.post("/ssh/disconnect", requireAuth, async (req, res) => {
  try {
    await hostManager.stop(hostManager.requestHostId(req));
    const entry = hostManager.entry(hostManager.requestHostId(req));
    res.json({ ok: true, message: "SSH disconnected", status: entry ? entry.ssh.getStatus() : hostManager.activeStatus() });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to disconnect SSH" });
  }
});

app.post("/ssh/test", requireAuth, async (req, res) => {
  try {

    const targetEntry = hostManager.entry(hostManager.requestHostId(req));
    const saved = targetEntry ? targetEntry.host : readConfig();
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const keys = ["SSH_HOST", "SSH_PORT", "SSH_USERNAME", "SSH_PASSWORD", "SSH_PRIVATE_KEY_PATH", "SSH_PRIVATE_KEY", "SSH_NO_AUTH"];
    const merged = { ...saved };

    for (const k of keys) {
      if (body[k] === undefined) continue;
      if (["SSH_PASSWORD", "SSH_PRIVATE_KEY", "SSH_PRIVATE_KEY_PATH"].includes(k)) {
        merged[k] = unmaskValue(body[k], saved[k]);
      } else {
        merged[k] = body[k];
      }
    }

    if (merged.SSH_HOST !== undefined) {
      const h = validateHost(merged.SSH_HOST);
      if (!h) return res.status(400).json({ ok: false, message: "Invalid SSH host" });
      merged.SSH_HOST = h;
    }
    if (merged.SSH_PORT !== undefined) {
      const p = validatePort(merged.SSH_PORT);
      if (!p) return res.status(400).json({ ok: false, message: "Invalid SSH port" });
      merged.SSH_PORT = p;
    }
    if (merged.SSH_USERNAME !== undefined) {
      const u = validateUsername(merged.SSH_USERNAME);
      if (u === null) return res.status(400).json({ ok: false, message: "Invalid SSH username/token" });
      merged.SSH_USERNAME = u;
    }
    if (merged.SSH_PASSWORD !== undefined) merged.SSH_PASSWORD = sanitizeString(merged.SSH_PASSWORD);
    if (merged.SSH_PRIVATE_KEY_PATH !== undefined) merged.SSH_PRIVATE_KEY_PATH = sanitizeString(merged.SSH_PRIVATE_KEY_PATH);
    if (merged.SSH_PRIVATE_KEY !== undefined) merged.SSH_PRIVATE_KEY = sanitizeString(merged.SSH_PRIVATE_KEY, 4096);
    if (merged.SSH_NO_AUTH !== undefined) merged.SSH_NO_AUTH = merged.SSH_NO_AUTH === true || merged.SSH_NO_AUTH === "true";

    const ssh = buildSshConfig(merged);
    const mode = authMode(merged);

    if (mode === "none") {
      return res.status(400).json({
        ok: false,
        message: "SSH configuration is incomplete: provide a password, a private key, or enable No Auth"
      });
    }

    const result = await testSshConnection(ssh);
    res.json({
      ok: result.ok,
      message: result.ok ? "SSH connection successful" : "SSH connection failed",
      latencyMs: result.latencyMs,
      host: result.host,
      port: result.port,
      username: result.username,
      authMode: mode,
      shellOk: result.shellOk,
      error: result.error,
      timestamp: result.timestamp
    });
  } catch (err) {
    const message = err && err.message ? err.message : "Failed to test SSH connection";
    res.status(500).json({ ok: false, message });
  }
});

const uploadTempDir = path.join(os.tmpdir(), "vyssh-uploads");
try {
  fs.mkdirSync(uploadTempDir, { recursive: true });
} catch (_) {}

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, uploadTempDir),
    filename: (_req, _file, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(8).toString("hex")}`)
  }),
  limits: { fileSize: 1024 * 1024 * 1024 }
});

function sftpReaddir(sftp, dirPath) {
  return new Promise((resolve, reject) => {
    sftp.readdir(dirPath, (err, list) => {
      if (err) return reject(err);
      resolve(list.map((item) => ({
        name: item.filename,
        size: item.attrs.size,
        mtime: item.attrs.mtime * 1000,
        isDirectory: item.longname.startsWith("d"),
        isFile: item.longname.startsWith("-"),
        longname: item.longname
      })));
    });
  });
}

function sftpStat(sftp, p) {
  return new Promise((resolve, reject) => {
    sftp.stat(p, (err, stats) => (err ? reject(err) : resolve(stats)));
  });
}

function sftpMkdir(sftp, p) {
  return new Promise((resolve, reject) => {
    sftp.mkdir(p, (err) => (err ? reject(err) : resolve()));
  });
}

function sftpRename(sftp, from, to) {
  return new Promise((resolve, reject) => {
    sftp.rename(from, to, (err) => (err ? reject(err) : resolve()));
  });
}

function sftpUnlink(sftp, p) {
  return new Promise((resolve, reject) => {
    sftp.unlink(p, (err) => (err ? reject(err) : resolve()));
  });
}

function sftpRmdir(sftp, p) {
  return new Promise((resolve, reject) => {
    sftp.rmdir(p, (err) => (err ? reject(err) : resolve()));
  });
}

async function sftpCollectEntries(sftp, targetPath, list = []) {
  const stats = await sftpStat(sftp, targetPath);
  if (!stats.isDirectory()) {
    list.push({ path: targetPath, isDir: false });
    return list;
  }
  list.push({ path: targetPath, isDir: true });
  const items = await sftpReaddir(sftp, targetPath);
  for (const item of items) {
    if (item.name === "." || item.name === "..") continue;
    await sftpCollectEntries(sftp, path.posix.join(targetPath, item.name), list);
  }
  return list;
}

const FILE_JOB_TTL_MS = 5 * 60 * 1000;
const fileJobs = new Map();

function fileJobSnapshot(job) {
  const total = job.total || 0;
  const processed = job.processed || 0;
  return {
    id: job.id,
    type: job.type,
    status: job.status,
    total,
    processed,
    percent: job.status === "done" ? 100 : total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : null,
    current: job.current || "",
    message: job.message || "",
    error: job.error || null,
    result: job.result || null,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt || null
  };
}

function broadcastFileJob(job) {
  if (!job.clients || !job.clients.size) return;
  const payload = `data: ${JSON.stringify(fileJobSnapshot(job))}\n\n`;
  for (const client of job.clients) {
    try {
      client.write(payload);
    } catch (_) {
      job.clients.delete(client);
    }
  }
}

function createFileJob(type, message) {
  const job = {
    id: crypto.randomBytes(12).toString("hex"),
    type,
    status: "running",
    total: 0,
    processed: 0,
    current: "",
    message: message || "",
    error: null,
    result: null,
    startedAt: Date.now(),
    finishedAt: null,
    clients: new Set()
  };
  fileJobs.set(job.id, job);
  return job;
}

function updateFileJob(job, patch) {
  Object.assign(job, patch);
  broadcastFileJob(job);
}

function closeFileJobClients(job) {
  for (const client of job.clients) {
    try {
      client.end();
    } catch (_) {}
  }
  job.clients.clear();
}

function finishFileJob(job, result) {
  job.status = "done";
  job.result = result || null;
  job.finishedAt = Date.now();
  job.current = "";
  job.message = "Completed";
  broadcastFileJob(job);
  closeFileJobClients(job);
  const timer = setTimeout(() => fileJobs.delete(job.id), FILE_JOB_TTL_MS);
  if (timer.unref) timer.unref();
}

function failFileJob(job, message) {
  job.status = "error";
  job.error = message || "Operation failed";
  job.finishedAt = Date.now();
  job.message = job.error;
  broadcastFileJob(job);
  closeFileJobClients(job);
  const timer = setTimeout(() => fileJobs.delete(job.id), FILE_JOB_TTL_MS);
  if (timer.unref) timer.unref();
}

function resolveRemotePath(input) {
  const normalized = normalizeRemotePath(input);
  if (normalized === null) throw new Error("Invalid path");
  return normalized;
}

app.get("/api/files", requireAuth, async (req, res) => {
  let sftp = null;
  try {
    const dirPath = resolveRemotePath(req.query.path || ".");
    sftp = await sshFor(req).getSFTP();
    const items = await sftpReaddir(sftp, dirPath);
    items.sort((a, b) => {
      if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    res.json({ ok: true, path: dirPath, items });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to read directory" });
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
  }
});

app.get("/api/files/download", requireAuth, async (req, res) => {
  let sftp = null;
  try {
    const filePath = resolveRemotePath(req.query.path);
    sftp = await sshFor(req).getSFTP();
    const stats = await sftpStat(sftp, filePath);
    if (stats.isDirectory()) {
      return res.status(400).json({ ok: false, message: "Path is a directory" });
    }
    res.setHeader("Content-Disposition", `attachment; filename="${path.posix.basename(filePath)}"`);
    res.setHeader("Content-Length", stats.size);
    const stream = sftp.createReadStream(filePath);
    stream.on("error", (err) => {
      if (!res.headersSent) res.status(500).json({ ok: false, message: "Download failed" });
      else res.end();
    });
    stream.pipe(res);
  } catch (err) {
    if (sftp) try { sftp.end(); } catch (_) {}
    if (!res.headersSent) res.status(500).json({ ok: false, message: "Download failed" });
  }
});

app.post("/api/files/upload", requireAuth, upload.single("file"), async (req, res) => {
  let sftp = null;
  try {
    if (!req.file) return res.status(400).json({ ok: false, message: "File must be uploaded (field: file)" });
    const dirPath = resolveRemotePath(req.query.path || req.body.path || ".");
    const originalName = path.posix.basename(String(req.file.originalname || "upload.bin").replace(/\\/g, "/"));
    if (!originalName || originalName === "." || originalName === "..") throw new Error("Invalid file name");
    const target = path.posix.join(dirPath, originalName);
    sftp = await sshFor(req).getSFTP();
    await new Promise((resolve, reject) => {
      const readStream = fs.createReadStream(req.file.path);
      const writeStream = sftp.createWriteStream(target);
      readStream.on("error", reject);
      writeStream.on("error", reject);
      writeStream.on("close", resolve);
      readStream.pipe(writeStream);
    });
    res.json({ ok: true, path: target });
  } catch (err) {
    if (!res.headersSent) res.status(500).json({ ok: false, message: err && err.message ? err.message : "Upload failed" });
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
    if (req.file && req.file.path) fs.unlink(req.file.path, () => {});
  }
});

function shQuote(value) {
  return `'` + String(value).replace(/'/g, "'\\''") + `'`;
}

function normalizeArchiveName(name, format, sourceName) {
  let raw = String(name || "").trim().replace(/\\/g, "/");
  raw = path.posix.basename(raw);
  if (!raw || raw === "." || raw === "..") throw new Error("Invalid archive name");
  raw = raw.replace(/\.(zip|tar\.gz|tgz|tar|tar\.bz2|tbz2|tar\.xz|txz)$/i, "");
  if (!raw) raw = "archive";
  let result = raw + (format === "zip" ? ".zip" : ".tar.gz");
  if (result === sourceName) result = sourceName + "-backup" + (format === "zip" ? ".zip" : ".tar.gz");
  return result;
}

function archiveKindForName(name) {
  const lower = String(name || "").toLowerCase();
  if (lower.endsWith(".zip")) return "zip";
  if (lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) return "tar.gz";
  if (lower.endsWith(".tar.bz2") || lower.endsWith(".tbz2")) return "tar.bz2";
  if (lower.endsWith(".tar.xz") || lower.endsWith(".txz")) return "tar.xz";
  if (lower.endsWith(".tar")) return "tar";
  return null;
}

function archiveFolderName(name) {
  const base = String(name || "").replace(/\.(zip|tar\.gz|tgz|tar\.bz2|tbz2|tar\.xz|txz|tar)$/i, "");
  return base || String(name || "extracted");
}

async function runDeleteJob(job, targetPath, ssh) {
  let sftp = null;
  try {
    sftp = await ssh.getSFTP();
    updateFileJob(job, { message: "Scanning..." });
    const entries = await sftpCollectEntries(sftp, targetPath);
    if (entries.length === 0) throw new Error("Delete target was not found");
    updateFileJob(job, { total: entries.length, processed: 0, message: "Deleting..." });
    const files = entries.filter((entry) => !entry.isDir);
    const dirs = entries.filter((entry) => entry.isDir).reverse();
    for (const entry of [...files, ...dirs]) {
      updateFileJob(job, { current: entry.path });
      if (entry.isDir) await sftpRmdir(sftp, entry.path);
      else await sftpUnlink(sftp, entry.path);
      updateFileJob(job, { processed: job.processed + 1 });
    }
    finishFileJob(job, { path: targetPath, removed: entries.length });
  } catch (err) {
    failFileJob(job, err && err.message ? err.message : "Failed to delete");
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
  }
}

async function runCompressJob(job, options, ssh) {
  try {
    updateFileJob(job, { message: `Compressing ${options.sourceName}...` });
    const archiveRef = `./${options.archiveName}`;
    const sourceRef = `./${options.sourceName}`;
    const command = options.format === "zip"
      ? `cd ${shQuote(options.dirPath)} && zip -r -q ${shQuote(archiveRef)} ${shQuote(sourceRef)}`
      : `cd ${shQuote(options.dirPath)} && tar -czf ${shQuote(archiveRef)} ${shQuote(sourceRef)}`;
    const result = await ssh.exec(command);
    if (result.code !== 0) {
      const detail = String(result.stderr || result.stdout || "").trim();
      throw new Error(detail ? detail : `Compression failed with exit code ${result.code}`);
    }
    finishFileJob(job, { path: path.posix.join(options.dirPath, options.archiveName), format: options.format });
  } catch (err) {
    failFileJob(job, err && err.message ? err.message : "Compression failed");
  }
}

async function runExtractJob(job, options, ssh) {
  try {
    const kind = archiveKindForName(options.archiveName);
    if (!kind) throw new Error("Unsupported archive format");
    updateFileJob(job, { message: `Extracting ${options.archiveName}...` });
    const archiveRef = `./${options.archiveName}`;
    let command;
    if (kind === "zip") {
      command = `cd ${shQuote(options.dirPath)} && mkdir -p ${shQuote(options.destName)} && unzip -o -q ${shQuote(archiveRef)} -d ${shQuote(options.destName)}`;
    } else {
      const flag = kind === "tar" ? "" : kind === "tar.gz" ? "z" : kind === "tar.bz2" ? "j" : "J";
      command = `cd ${shQuote(options.dirPath)} && mkdir -p ${shQuote(options.destName)} && tar -x${flag}f ${shQuote(archiveRef)} -C ${shQuote(options.destName)}`;
    }
    const result = await ssh.exec(command);
    if (result.code !== 0) {
      const detail = String(result.stderr || result.stdout || "").trim();
      throw new Error(detail ? detail : `Extraction failed with exit code ${result.code}`);
    }
    finishFileJob(job, { path: path.posix.join(options.dirPath, options.destName), kind });
  } catch (err) {
    failFileJob(job, err && err.message ? err.message : "Extraction failed");
  }
}

app.post("/api/files/mkdir", requireAuth, async (req, res) => {
  let sftp = null;
  try {
    const target = resolveRemotePath(req.body?.path);
    sftp = await sshFor(req).getSFTP();
    await sftpMkdir(sftp, target);
    res.json({ ok: true, path: target });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to create folder" });
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
  }
});

app.post("/api/files/delete", requireAuth, (req, res) => {
  try {
    const target = resolveRemotePath(req.body?.path);
    if (!target || target === ".") throw new Error("Invalid delete target");
    const ssh = sshFor(req);
    const job = createFileJob("delete", "Preparing deletion...");
    setImmediate(() => runDeleteJob(job, target, ssh));
    res.json({ ok: true, jobId: job.id, path: target });
  } catch (err) {
    res.status(400).json({ ok: false, message: "Failed to start deletion" });
  }
});

app.get("/api/files/jobs/:id", requireAuth, (req, res) => {
  const job = fileJobs.get(req.params.id);
  if (!job) return res.status(404).json({ ok: false, message: "Job not found" });
  res.json({ ok: true, job: fileJobSnapshot(job) });
});

app.get("/api/files/jobs/:id/events", requireAuth, (req, res) => {
  const job = fileJobs.get(req.params.id);
  if (!job) return res.status(404).json({ ok: false, message: "Job not found" });
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (res.flushHeaders) res.flushHeaders();
  res.write(`data: ${JSON.stringify(fileJobSnapshot(job))}\n\n`);
  if (job.status !== "running") {
    return res.end();
  }
  job.clients.add(res);
  const heartbeat = setInterval(() => {
    try {
      res.write(": ping\n\n");
    } catch (_) {}
  }, 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    job.clients.delete(res);
  });
});

app.post("/api/files/compress", requireAuth, (req, res) => {
  try {
    const dirPath = resolveRemotePath(req.body?.dir || req.body?.path || ".");
    const sourceName = path.posix.basename(String(req.body?.name || "").replace(/\\/g, "/"));
    const format = String(req.body?.format || "zip").toLowerCase();
    const toolMap = { zip: "zip", "tar.gz": "tar" };
    if (!sourceName || sourceName === "." || sourceName === "..") throw new Error("Invalid source path");
    if (!toolMap[format]) throw new Error("Unsupported compression format");
    const archiveName = normalizeArchiveName(req.body?.archiveName || sourceName, format, sourceName);
    const sourcePath = path.posix.join(dirPath, sourceName);
    const archivePath = path.posix.join(dirPath, archiveName);
    const ssh = sshFor(req);
    const job = createFileJob("compress", "Preparing compression...");
    setImmediate(() => runCompressJob(job, { dirPath, sourceName, format, archiveName }, ssh));
    res.json({ ok: true, jobId: job.id, path: archivePath, source: sourcePath, format });
  } catch (err) {
    res.status(400).json({ ok: false, message: err && err.message ? err.message : "Failed to start compression" });
  }
});

app.post("/api/files/extract", requireAuth, (req, res) => {
  try {
    const dirPath = resolveRemotePath(req.body?.dir || req.body?.path || ".");
    const archiveName = path.posix.basename(String(req.body?.name || "").replace(/\\/g, "/"));
    if (!archiveName || archiveName === "." || archiveName === "..") throw new Error("Invalid archive name");
    if (!archiveKindForName(archiveName)) throw new Error("Unsupported archive format");
    const destName = path.posix.basename(String(req.body?.dest || archiveFolderName(archiveName)).replace(/\\/g, "/"));
    if (!destName || destName === "." || destName === "..") throw new Error("Invalid destination folder");
    const archivePath = path.posix.join(dirPath, archiveName);
    const ssh = sshFor(req);
    const job = createFileJob("extract", "Preparing extraction...");
    setImmediate(() => runExtractJob(job, { dirPath, archiveName, destName }, ssh));
    res.json({ ok: true, jobId: job.id, path: path.posix.join(dirPath, destName), archive: archivePath });
  } catch (err) {
    res.status(400).json({ ok: false, message: err && err.message ? err.message : "Failed to start extraction" });
  }
});

app.post("/api/files/rename", requireAuth, async (req, res) => {
  let sftp = null;
  try {
    const from = resolveRemotePath(req.body?.from);
    const to = resolveRemotePath(req.body?.to);
    sftp = await sshFor(req).getSFTP();
    await sftpRename(sftp, from, to);
    res.json({ ok: true, from, to });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to rename" });
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
  }
});

function sftpReadFile(sftp, filePath, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    sftp.stat(filePath, (err, stats) => {
      if (err) return reject(err);
      if (stats.isDirectory()) return reject(new Error("Path is a directory"));
      if (stats.size > maxBytes) return reject(new Error("File too large"));
      const chunks = [];
      const stream = sftp.createReadStream(filePath);
      stream.on("data", (c) => chunks.push(c));
      stream.on("error", reject);
      stream.on("close", () => resolve({ buffer: Buffer.concat(chunks), size: stats.size }));
    });
  });
}

function sftpWriteFile(sftp, filePath, content) {
  return new Promise((resolve, reject) => {
    const stream = sftp.createWriteStream(filePath);
    stream.on("close", resolve);
    stream.on("error", reject);
    stream.end(content, "utf8");
  });
}

app.get("/api/files/read", requireAuth, async (req, res) => {
  let sftp = null;
  try {
    const filePath = resolveRemotePath(req.query.path);
    sftp = await sshFor(req).getSFTP();
    const { buffer, size } = await sftpReadFile(sftp, filePath);
    res.json({ ok: true, path: filePath, size, content: buffer.toString("utf8") });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to read file" });
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
  }
});

app.post("/api/files/save", requireAuth, async (req, res) => {
  let sftp = null;
  try {
    const filePath = resolveRemotePath(req.body?.path);
    const content = typeof req.body?.content === "string" ? req.body.content : "";
    sftp = await sshFor(req).getSFTP();
    await sftpWriteFile(sftp, filePath, content);
    res.json({ ok: true, path: filePath });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to save file" });
  } finally {
    if (sftp) try { sftp.end(); } catch (_) {}
  }
});

function parsePorts(stdout) {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return [];
  const dataLines = lines[0].toLowerCase().includes("netid") || lines[0].toLowerCase().includes("proto") ? lines.slice(1) : lines;
  return dataLines.map((line) => {
    const cols = line.split(/\s+/);
    if (line.match(/^(tcp|udp)\b/i)) {
      const portMatch = cols[4] ? cols[4].match(/:(\d+)$/) : null;
      return { proto: cols[0] || "", state: cols[1] || "", local: cols[4] || "", port: portMatch ? portMatch[1] : "", peer: cols[5] || "", process: cols.slice(6).join(" ") || "", raw: line };
    }
    if (line.match(/^(tcp6?|udp6?)\b/i)) {
      const portMatch = cols[3] ? cols[3].match(/:(\d+)$/) : null;
      return { proto: cols[0] || "", state: cols[5] || "", local: cols[3] || "", port: portMatch ? portMatch[1] : "", peer: cols[4] || "", process: cols[6] || "", raw: line };
    }
    return { proto: "", state: "", local: "", port: "", peer: "", process: "", raw: line };
  });
}

const publicIpCache = new Map();
const publicIpProbes = new Map();
const PUBLIC_IP_TTL_MS = 10 * 60 * 1000;

async function getPublicIp(ssh, cacheKey, fallbackHost) {
  const key = cacheKey || "default";
  const cached = publicIpCache.get(key);
  if (cached && Date.now() - cached.at < PUBLIC_IP_TTL_MS) return cached.ip;
  const running = publicIpProbes.get(key);
  if (running) return running;

  const probe = (async () => {
    try {
      const cmd =
        "curl -s -4 -m5 ifconfig.me 2>/dev/null || curl -s -4 -m5 api.ipify.org 2>/dev/null || curl -s -4 -m5 icanhazip.com 2>/dev/null || true";
      const r = await ssh.exec(cmd, { timeout: 15000 });
      const ip = String(r.stdout || "").trim().split(/\s+/)[0] || "";
      if (/^[A-Za-z0-9.:[\]-]+$/.test(ip)) {
        publicIpCache.set(key, { ip, at: Date.now() });
        return ip;
      }
    } catch (_) {

    }
    return fallbackHost || "";
  })().finally(() => {
    publicIpProbes.delete(key);
  });
  publicIpProbes.set(key, probe);
  return probe;
}

function formatPublicUrl(ip, port) {
  const host = ip.includes(":") && !ip.startsWith("[") ? `[${ip}]` : ip;
  return `http://${host}:${port}`;
}

async function getProcessTree(ssh) {
  const r = await ssh.exec("ps -eo pid=,ppid=", { timeout: 8000 });
  const map = new Map();
  for (const line of String(r.stdout || "").split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (m) map.set(Number(m[1]), Number(m[2]));
  }
  return map;
}

function isDescendant(pid, ancestor, parents) {
  let p = Number(pid);
  const seen = new Set();
  while (p > 1 && parents.has(p) && !seen.has(p)) {
    if (p === ancestor) return true;
    seen.add(p);
    p = parents.get(p);
  }
  return p === ancestor;
}

function readExposedPorts() {
  const list = readConfig().EXPOSED_PORTS;
  return Array.isArray(list) ? list.filter((e) => e && Number(e.port) > 0) : [];
}

const MAX_TERMINAL_SESSIONS = 8;
const terminalSessions = new Map();
let terminalSessionSequence = 0;
let defaultTerminalSessionId = "";

function createTerminalSession(hostId) {
  const host = hostManager.entry(hostId);
  terminalSessionSequence += 1;
  const entry = {
    id: crypto.randomBytes(12).toString("hex"),
    name: `Session ${terminalSessionSequence}`,
    hostId: host ? host.id : "",
    createdAt: new Date().toISOString(),
    session: new TerminalSession(host ? host.ssh : hostManager.stubSsh(), console)
  };
  terminalSessions.set(entry.id, entry);
  return entry;
}

function ensureTerminalSession(hostId) {
  const resolved = hostManager.resolveId(hostId);
  if (!resolved) return createTerminalSession("");
  const existing = Array.from(terminalSessions.values()).find((entry) => entry.hostId === resolved);
  if (existing) return existing;
  return createTerminalSession(resolved);
}

function rebindPendingTerminalSessions() {
  const host = hostManager.entry("");
  if (!host) return;
  for (const entry of terminalSessions.values()) {
    if (entry.hostId || entry.session.isAlive) continue;
    entry.hostId = host.id;
    entry.session.sshManager = host.ssh;
  }
}

function closeTerminalSessionsOfHost(hostId) {
  for (const entry of Array.from(terminalSessions.values())) {
    if (entry.hostId !== hostId) continue;
    entry.session.close();
    terminalSessions.delete(entry.id);
    if (defaultTerminalSessionId === entry.id) defaultTerminalSessionId = terminalSessions.keys().next().value || "";
  }
  if (!terminalSessions.size) defaultTerminalSessionId = createTerminalSession("").id;
}

defaultTerminalSessionId = createTerminalSession("").id;

function projectTunnelPortEntry() {
  const projectTunnel = projectTunnelManager.getStatus();
  if (!projectTunnel.connected) return null;
  return {
    proto: "tcp",
    state: "EXPOSED",
    local: `127.0.0.1:${projectTunnel.port}`,
    port: String(projectTunnel.port),
    peer: "",
    process: "VySSH project · Ngrok",
    raw: "",
    pid: null,
    host: "127.0.0.1",
    public: true,
    url: projectTunnel.url,
    publicUrl: projectTunnel.url,
    exposed: true,
    via: "ngrok",
    localProject: true
  };
}

app.get("/api/terminal/sessions", requireAuth, (req, res) => {

  const rawFilter = req.query.hostId !== undefined ? String(req.query.hostId) : "";

  if (rawFilter && !hostManager.entries.has(rawFilter)) {
    return res.json({ ok: true, hostId: rawFilter, defaultSessionId: "", sessions: [] });
  }
  const filter = rawFilter ? hostManager.resolveId(rawFilter) : null;

  if (filter && !Array.from(terminalSessions.values()).some((entry) => entry.hostId === filter)) {
    ensureTerminalSession(filter);
  }
  const sessions = Array.from(terminalSessions.values()).filter((entry) =>
    filter ? entry.hostId === filter : true
  );
  res.json({
    ok: true,
    hostId: filter || hostManager.getActiveId(),
    defaultSessionId: sessions.length ? sessions[0].id : defaultTerminalSessionId,
    sessions: sessions.map((entry) => ({
      id: entry.id,
      name: entry.name,
      hostId: entry.hostId,
      createdAt: entry.createdAt,
      active: entry.session.isAlive,
      clients: entry.session.attachedClients
    }))
  });
});

app.post("/api/terminal/sessions", requireAuth, (req, res) => {
  const hostId = hostManager.resolveId(req.body && req.body.hostId);
  const perHost = Array.from(terminalSessions.values()).filter((entry) => entry.hostId === hostId).length;
  if (perHost >= MAX_TERMINAL_SESSIONS) {
    return res.status(409).json({ ok: false, message: `Maximum ${MAX_TERMINAL_SESSIONS} terminal sessions` });
  }
  const entry = createTerminalSession(hostId);
  res.status(201).json({ ok: true, session: { id: entry.id, name: entry.name, hostId: entry.hostId, createdAt: entry.createdAt } });
});

app.delete("/api/terminal/sessions/:id", requireAuth, (req, res) => {
  const entry = terminalSessions.get(req.params.id);
  if (!entry) return res.status(404).json({ ok: false, message: "Terminal session not found" });
  const siblings = Array.from(terminalSessions.values()).filter((other) => other.hostId === entry.hostId);
  if (siblings.length <= 1) {
    return res.status(409).json({ ok: false, message: "At least one terminal session is required" });
  }
  entry.session.close();
  terminalSessions.delete(entry.id);
  if (defaultTerminalSessionId === entry.id) defaultTerminalSessionId = siblings[1].id;
  res.json({ ok: true, defaultSessionId: defaultTerminalSessionId });
});

app.get("/api/runtime/status", requireAuth, (req, res) => {
  res.json({ ok: true, ...runtimeManager.snapshot(hostIdFor(req)) });
});

async function startRuntimeRoute(req, res, restart = false) {
  try {
    const ssh = sshFor(req);
    if (ssh.getStatus().status !== "connected") {
      return res.status(409).json({ ok: false, message: "SSH not connected" });
    }
    const body = req.body || {};
    if (!RUNTIMES[body.runtime]) {
      return res.status(400).json({ ok: false, message: "Choose a supported runtime type" });
    }
    const state = await runtimeManager.start(hostIdFor(req), ssh, body.runtime, body.command, {
      restart,
      cwd: body.cwd,
      installCommand: body.installCommand,
      interactiveInput: body.interactiveInput === true || body.interactiveInput === "true"
    });
    res.json({ ok: true, ...state });
  } catch (error) {
    res.status(409).json({ ok: false, message: error.message || "Failed to start runtime" });
  }
}

app.post("/api/runtime/start", requireAuth, (req, res) => startRuntimeRoute(req, res));
app.post("/api/runtime/restart", requireAuth, (req, res) => startRuntimeRoute(req, res, true));

app.post("/api/runtime/stop", requireAuth, async (req, res) => {
  try {
    const hostId = hostIdFor(req);
    await runtimeManager.stop(hostId);
    res.json({ ok: true, ...runtimeManager.snapshot(hostId) });
  } catch (error) {
    res.status(409).json({ ok: false, message: error.message || "Failed to stop runtime" });
  }
});

app.post("/api/runtime/input", requireAuth, (req, res) => {
  try {
    const state = runtimeManager.sendInput(hostIdFor(req), req.body && req.body.input);
    res.json({ ok: true, ...state });
  } catch (error) {
    res.status(400).json({ ok: false, message: error.message || "Runtime input rejected" });
  }
});

app.post("/api/runtime/clear", requireAuth, (req, res) => {
  res.json({ ok: true, ...runtimeManager.clearLogs(hostIdFor(req)) });
});

app.post("/api/runtime/top", requireAuth, async (req, res) => {
  try {
    const ssh = sshFor(req);
    if (ssh.getStatus().status !== "connected") {
      return res.status(409).json({ ok: false, message: "SSH not connected" });
    }
    const result = await ssh.exec(
      "if command -v top >/dev/null 2>&1; then top -b -n 1 | head -n 14; else ps -eo pid,stat,%cpu,%mem,args --sort=-%cpu | head -n 14; fi",
      { timeout: 10000 }
    );
    const hostId = hostIdFor(req);
    const output = result.stdout || result.stderr || `top exited with code ${result.code}`;
    res.json({ ok: true, ...runtimeManager.appendExternal(hostId, `Top snapshot\n${output}`) });
  } catch (error) {
    res.status(409).json({ ok: false, message: error.message || "Failed to read process list" });
  }
});

app.get("/api/ports", requireAuth, async (req, res) => {
  try {
    const ssh = sshFor(req);
    const hostId = hostIdFor(req);
    const hostEntry = hostManager.entry(hostId);
    const host = hostEntry ? hostEntry.host.SSH_HOST : sshConfig.host;
    const st = ssh.getStatus ? ssh.getStatus() : {};
    if (st.status !== "connected") {
      const projectPort = projectTunnelPortEntry();
      return res.json({
        ok: true,
        host,
        hostId,
        ports: projectPort ? [projectPort] : [],
        scope: "all",
        filterMode: "all",
        sessionId: defaultTerminalSessionId,
        message: projectPort ? "SSH not connected · dashboard available via Ngrok" : "SSH not connected"
      });
    }
    const cmd = "ss -tunlp 2>/dev/null || netstat -tunlp 2>/dev/null || ss -lntup 2>/dev/null || netstat -lntup 2>/dev/null";
    const result = await ssh.exec(cmd, { timeout: 10000 });
    const output = (result.stdout || "").trim();

    const showAllSessions = req.query.scope === "all";
    const selectedSession = terminalSessions.get(String(req.query.sessionId || "")) || terminalSessions.get(defaultTerminalSessionId);

    let shellPids = [];
    if (!showAllSessions && selectedSession) {
      try {
        shellPids = (await selectedSession.session.resolveShellPids()) || [];
      } catch (_) {
        shellPids = [];
      }
    }

    let allPorts = parsePorts(output).map((p) => {
      const port = p.port;
      const local = p.local || "";
      const isPublicBind = /^(0\.0\.0\.0|::|\*|\[::\])(?::|$)/.test(local);
      const isLoopback = /^(127\.0\.0\.1|::1|\[::\])(?::|$)/.test(local);
      const bindHost = isLoopback ? "127.0.0.1" : host;
      const url = port ? `http://${bindHost}:${port}` : "";
      const m = String(p.process || "").match(/pid=(\d+)/);
      return { ...p, pid: m ? Number(m[1]) : null, host: bindHost, public: isPublicBind, url };
    });

    let filterMode = "all";
    if (!showAllSessions && shellPids.length) {
      try {
        const parents = await getProcessTree(ssh);
        allPorts = allPorts.filter((p) => p.pid && shellPids.some((sp) => isDescendant(p.pid, sp, parents)));
        filterMode = "session";
      } catch (_) {
        filterMode = "all";
      }
    }

    const publicIp = await getPublicIp(ssh, hostId, host);

    const exposedList = readExposedPorts().filter((e) => !e.hostId || e.hostId === hostId);

    const tunnels = readTunnels().filter((t) => !t.hostId || t.hostId === hostId);
    let alive = new Set();
    if (tunnels.length) alive = await tunnelsFor(req).alivePids(tunnels.map((t) => t.pid));
    const liveTunnels = tunnels.filter((t) => alive.has(Number(t.pid)));
    const tunnelByPort = new Map(tunnels.map((t) => [String(t.port), t]));

    const viaLabel = { ngrok: "Ngrok tunnel", serveo: "Serveo.net", "localhost.run": "localhost.run", tunnl: "tunnl.gg" };
    const exposedPorts = new Set(exposedList.map((e) => String(e.port)));
    const exposedEntries = exposedList.map((e) => {
      const port = String(e.port);
      const tunnel = tunnelByPort.get(port);
      const via = e.via || (tunnel ? tunnel.provider : "direct");
      const publicUrl = tunnel ? tunnel.url : formatPublicUrl(publicIp, port);
      return {
        proto: "tcp",
        state: "EXPOSED",
        local: `0.0.0.0:${port}`,
        port,
        peer: "",
        process: via === "direct" ? "Added via dashboard" : (viaLabel[via] || "Tunnel"),
        raw: "",
        pid: null,
        host: publicIp,
        public: true,
        url: publicUrl,
        publicUrl,
        exposed: true,
        via,
        tunnel: tunnel
          ? { provider: tunnel.provider, pid: tunnel.pid, startedAt: tunnel.startedAt }
          : null
      };
    });
    const projectPort = projectTunnelPortEntry();
    const merged = [
      ...exposedEntries,
      ...allPorts.filter((p) => !exposedPorts.has(String(p.port))),
      ...(projectPort ? [projectPort] : [])
    ];
    for (const p of merged) {
      if (p.port) {
        if (p.localProject) continue;
        const tunnel = tunnelByPort.get(String(p.port));
        if (tunnel) {
          p.publicUrl = tunnel.url;
          p.via = tunnel.provider;
        } else {
          p.publicUrl = formatPublicUrl(publicIp, p.port);
        }
      }
    }

    let tunnelTools = { ngrok: false, ngrokToken: false };
    try {
      const t = await tunnelsFor(req).detectTools();
      tunnelTools = {
        ngrok: Boolean(t.ngrok),
        ngrokToken: Boolean(t.ngrokTokenFile)
      };
    } catch (_) {

    }

    res.json({
      ok: true,
      host,
      hostId,
      publicIp,
      shellPid: shellPids[0] || null,
      shellPids,
      sessionId: selectedSession ? selectedSession.id : defaultTerminalSessionId,
      scope: showAllSessions ? "all" : "session",
      filterMode,
      ports: merged,
      tunnels: liveTunnels,
      tunnelTools,
      raw: output,
      stderr: (result.stderr || "").trim(),
      code: result.code
    });
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    if (/not connected/i.test(msg)) {
      const entry = hostManager.entry(hostManager.requestHostId(req));
      return res.json({
        ok: true,
        host: entry ? entry.host.SSH_HOST : sshConfig.host,
        hostId: entry ? entry.id : "",
        ports: [],
        message: "SSH not connected"
      });
    }
    res.status(500).json({ ok: false, message: "Failed to fetch port list" });
  }
});

app.post("/api/ports/expose", requireAuth, async (req, res) => {
  try {
    const ssh = sshFor(req);
    const hostId = hostIdFor(req);
    const tunnelManager = tunnelsFor(req);
    const hostEntry = hostManager.entry(hostId);
    const hostLabel = hostEntry ? hostEntry.host.SSH_HOST : sshConfig.host;
    const rawPort = req.body && (req.body.port !== undefined ? req.body.port : req.body.portNumber);
      const port = Number(String(rawPort === undefined ? "" : rawPort).trim()) || 0;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return res.status(400).json({ ok: false, message: "Invalid port (1-65535)" });
    }

    const ngrokToken = String((req.body && req.body.ngrokToken) || "").trim();
    let via = String((req.body && req.body.via) || "ngrok").toLowerCase();
    if (via !== "ngrok") {
      return res.status(400).json({ ok: false, message: "Invalid public link method" });
    }

    let url;
    let tunnelInfo = null;
    const ngrokReady = ngrokToken.length > 0 || (await tunnelManager.hasNgrokToken());
    if (ngrokReady) {
      via = "ngrok";
      const previousTunnel = readTunnels().find((t) => Number(t.port) === port && (!t.hostId || t.hostId === hostId));
      if (previousTunnel) await tunnelManager.stopTunnel(previousTunnel.pid);
      const result = await tunnelManager.startTunnel({
        port,
        provider: via,
        ngrokToken
      });
      if (!result.ok) {
        return res.status(502).json({ ok: false, message: result.message || "Failed to start tunnel" });
      }
      const tunnels = readTunnels().filter((t) => !(Number(t.port) === port && (!t.hostId || t.hostId === hostId)));
      tunnels.push({
        port,
        hostId,
        provider: via,
        url: result.url,
        pid: result.pid,
        logFile: result.logFile || "",
        startedAt: new Date().toISOString()
      });
      saveTunnels(tunnels);
      url = result.url;
      tunnelInfo = { provider: via, pid: result.pid };
    } else {
      via = "direct";
      const publicIp = await getPublicIp(ssh, hostId, hostLabel);
      url = formatPublicUrl(publicIp, port);
    }

    const current = readExposedPorts();
    const existing = current.find((e) => Number(e.port) === port && (!e.hostId || e.hostId === hostId));
    if (!existing) {
      const updated = [...current, { port, hostId, via, createdAt: new Date().toISOString() }];
      const cfg = readConfig();
      cfg.EXPOSED_PORTS = updated;
      writeConfig(cfg);
      Object.assign(config, readConfig());
    } else if (existing.via !== via) {
      const updated = current.map((e) =>
        Number(e.port) === port && (!e.hostId || e.hostId === hostId)
          ? { ...e, via, hostId, updatedAt: new Date().toISOString() }
          : e
      );
      const cfg = readConfig();
      cfg.EXPOSED_PORTS = updated;
      writeConfig(cfg);
      Object.assign(config, readConfig());
    }

    res.json({
      ok: true,
      port,
      hostId,
      via,
      url,
      tunnel: tunnelInfo,
      publicIp: await getPublicIp(ssh, hostId, hostLabel),
      message: existing ? "Port already registered" : "Port added"
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err && err.message ? err.message : "Failed to add port" });
  }
});

app.get("/api/ngrok/project", requireAuth, (_req, res) => {
  const status = projectTunnelManager.getStatus();
  res.json({ ok: true, connected: status.connected, port: status.port, url: status.url });
});

app.post("/api/ngrok/project/connect", requireAuth, async (_req, res) => {
  try {
    const token = readConfig().NGROK_AUTHTOKEN || "";
    if (!token) return res.status(400).json({ ok: false, message: "Enter the Ngrok Authtoken in Settings first" });
    const status = await projectTunnelManager.connect(activePort, token);
    res.json({ ok: true, ...status, message: `Dashboard port ${activePort} connected to Ngrok` });
  } catch (err) {
    res.status(502).json({ ok: false, message: err && err.message ? err.message : "Failed to connect Ngrok" });
  }
});

app.post("/api/ngrok/project/disconnect", requireAuth, async (_req, res) => {
  try {
    await projectTunnelManager.disconnect();
    res.json({ ok: true, message: "Dashboard Ngrok tunnel disconnected" });
  } catch (err) {
    res.status(500).json({ ok: false, message: err && err.message ? err.message : "Failed to disconnect Ngrok" });
  }
});

app.post("/api/ports/remove", requireAuth, async (req, res) => {
  try {
    const port = Number(req.body && req.body.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return res.status(400).json({ ok: false, message: "Invalid port (1-65535)" });
    }

    const hostId = hostIdFor(req);
    const current = readExposedPorts();
    const ownEntries = current.filter((entry) => !entry.hostId || entry.hostId === hostId);
    const { removed, remaining: ownRemaining } = removePortRegistration(ownEntries, port);
    if (!removed) {
      return res.status(404).json({ ok: false, message: "Port not found in the public list" });
    }
    const remaining = [...current.filter((entry) => entry.hostId && entry.hostId !== hostId), ...ownRemaining];

    const tunnels = readTunnels();
    const tunnel = tunnels.find((entry) => Number(entry.port) === port && (!entry.hostId || entry.hostId === hostId));
    if (tunnel) await tunnelsFor(req).stopTunnel(tunnel.pid);

    const cfg = readConfig();
    cfg.EXPOSED_PORTS = remaining;
    cfg.TUNNELS = tunnels.filter((entry) => !(Number(entry.port) === port && (!entry.hostId || entry.hostId === hostId)));
    writeConfig(cfg);
    Object.assign(config, readConfig());

    res.json({
      ok: true,
      port,
      hostId,
      tunnelStopped: Boolean(tunnel),
      message: `Port ${port} removed from the public list`
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err && err.message ? err.message : "Failed to remove port" });
  }
});

app.post("/api/ports/tunnel/stop", requireAuth, async (req, res) => {
  try {
    const port = Number(req.body && req.body.port);
    const hostId = hostIdFor(req);
    const tunnels = readTunnels();
    const t = tunnels.find((x) => Number(x.port) === port && (!x.hostId || x.hostId === hostId));
    if (!t) {
      return res.status(404).json({ ok: false, message: "No tunnel for this port" });
    }
    await tunnelsFor(req).stopTunnel(t.pid);
    saveTunnels(tunnels.filter((x) => !(Number(x.port) === port && (!x.hostId || x.hostId === hostId))));
    res.json({ ok: true, message: `Tunnel for port ${port} stopped` });
  } catch (err) {
    res.status(500).json({ ok: false, message: err && err.message ? err.message : "Failed to stop tunnel" });
  }
});

function parseSystemInfo(stdout) {
  const sections = {};
  let current = "raw";
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.match(/^===([A-Z_]+)===$/);
    if (m) { current = m[1].toLowerCase(); sections[current] = []; continue; }
    (sections[current] = sections[current] || []).push(line);
  }
  const get = (k) => (sections[k] || []).join("\n").trim();
  const platformRaw = get("platform");
  const pretty = (platformRaw.match(/PRETTY_NAME="?([^"\n]+)"?/i) || [])[1] || "";
  const uname = (sections.platform || []).find((l) => l && !l.includes("PRETTY_NAME") && !l.startsWith("===")) || "";
  const uptimeRaw = get("uptime");
  const uptimeLine = (sections.uptime || []).find((l) => /up|load/i.test(l)) || "";
  const procUptime = ((sections.uptime || []).find((l) => /^\d+(\.\d+)?\s+\d+(\.\d+)?/.test(l)) || "").split(/\s+/)[0];
  let uptimeSeconds = procUptime ? Math.floor(Number(procUptime)) : null;
  const cpuRaw = get("cpu");
  const cpuModel = (cpuRaw.match(/Model name:\s*(.+)/i) || [])[1] || (cpuRaw.match(/model name\s*:\s*(.+)/i) || [])[1] || "";
  let cpuCores = (cpuRaw.match(/CPU\(s\):\s*(\d+)/i) || [])[1] || "";
  if (!cpuCores) {
    const numLines = (sections.cpu || []).map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number);
    const valid = numLines.find((n) => n > 0);
    if (valid) cpuCores = String(valid);
  }
  const cpuUsageMatch = cpuRaw.match(/Cpu\(s\):\s*([\d.]+)\s*us,\s*([\d.]+)\s*sy/i);
  const cpuUsage = cpuUsageMatch ? Math.round((parseFloat(cpuUsageMatch[1]) + parseFloat(cpuUsageMatch[2])) * 10) / 10 : null;
  const memRaw = get("mem");
  let mem = null;
  for (const l of (sections.mem || [])) {
    const m = l.match(/^Mem:\s+(\d+)\s+(\d+)\s+(\d+)/i);
    if (m) {
      const total = Number(m[1]); const used = Number(m[2]); const free = Number(m[3]);
      mem = { totalMB: total, usedMB: used, freeMB: free, usedPercent: total ? Math.round((used / total) * 100) : 0 };
    }
  }
  const disks = [];
  for (const l of (sections.disk || [])) {
    if (/Filesystem|Mounted on/i.test(l) || !l.trim()) continue;
    const parts = l.trim().split(/\s+/);
    if (parts.length >= 6) {
      const [source, size, used, avail, pcent, ...targetParts] = parts;
      const percent = parseInt(pcent, 10);
      disks.push({ source, size, used, avail, percent: Number.isFinite(percent) ? percent : 0, target: targetParts.join(" ") });
    }
  }

  const hostname = get("hostname");
  const rawIps = (sections.ips || []).join(" ").trim().split(/\s+/).filter(Boolean);
  const ipv4Re = /^(\d{1,3}\.){3}\d{1,3}$/;
  const ips = [...new Set(rawIps.filter((x) => ipv4Re.test(x)))];
  const publicIpRaw = get("public_ip").trim().split(/\s+/)[0] || "";
  const publicIp = /^[A-Za-z0-9.:[\]-]+$/.test(publicIpRaw) ? publicIpRaw : "";
  const ip = publicIp || ips[0] || (ipv4Re.test(hostname) ? hostname : "") || ips[0] || "";

  const gpus = [];
  for (const l of (sections.gpu || [])) {
    if (!l.trim()) continue;
    if (/,/.test(l) && /%|\d/.test(l) && !/VGA compatible controller|3D controller|Display controller/i.test(l)) {
      const parts = l.split(",").map(s => s.trim());
      if (parts.length >= 2) {
        gpus.push({ name: parts[0], usagePercent: parseInt(parts[1], 10) || null, memory: parts[2] || "" });
        continue;
      }
    }
    if (/nvidia|amd|intel|vga|3d|display/i.test(l)) {
      const cleaned = l.replace(/^\d+:\d+\.\d+\s+\S+:\s*/i, "").trim();
      if (cleaned) gpus.push({ name: cleaned, usagePercent: null, memory: "" });
    }
  }
  return {
    platform: { pretty: pretty || uname || "Unknown", uname: uname.trim() },
    host: { name: hostname, ips, publicIp, ip },
    ip,
    uptime: { text: uptimeLine.trim(), seconds: uptimeSeconds },
    cpu: { model: cpuModel.trim(), cores: cpuCores, usagePercent: cpuUsage },
    memory: mem,
    disks,
    gpus
  };
}

app.get("/api/system", requireAuth, async (req, res) => {
  try {
    const ssh = sshFor(req);
    const cmd = [
      "echo '===PLATFORM==='",
      "uname -srm 2>/dev/null",
      "cat /etc/os-release 2>/dev/null | grep PRETTY_NAME | head -1",
      "echo '===UPTIME==='",
      "uptime -p 2>/dev/null || uptime 2>/dev/null",
      "cat /proc/uptime 2>/dev/null | head -1",
      "echo '===CPU==='",
      "lscpu 2>/dev/null | grep -E 'Model name|^CPU\\(s\\):' | head -2",
      "grep -m1 'model name' /proc/cpuinfo 2>/dev/null",
      "grep -c '^processor' /proc/cpuinfo 2>/dev/null",
      "nproc 2>/dev/null",
      "getconf _NPROCESSORS_ONLN 2>/dev/null",
      "top -bn1 2>/dev/null | grep 'Cpu(s)' | head -1",
      "echo '===MEM==='",
      "free -m 2>/dev/null | head -2",
      "echo '===DISK==='",
      "df -h -x tmpfs -x devtmpfs -x squashfs 2>/dev/null | tail -n +2",
      "echo '===HOSTNAME==='",
      "hostname 2>/dev/null",
      "echo '===IPS==='",
      "hostname -I 2>/dev/null || ip -4 addr show scope global 2>/dev/null | awk '/inet /{print $2}' | cut -d/ -f1 || true",
      "echo '===PUBLIC_IP==='",
      "curl -s -4 -m5 ifconfig.me 2>/dev/null || curl -s -4 -m5 api.ipify.org 2>/dev/null || curl -s -4 -m5 icanhazip.com 2>/dev/null || true",
      "echo '===GPU==='",
      "nvidia-smi --query-gpu=name,utilization.gpu,memory.total --format=csv,noheader 2>/dev/null",
      "lspci 2>/dev/null | grep -i 'vga\\|3d\\|display' | head -5"
    ].join("; ");
    const result = await ssh.exec(cmd);
    const info = parseSystemInfo(result.stdout || "");
    const systemHostId = hostIdFor(req);
    const usage = info && info.cpu ? info.cpu.usagePercent : null;
    if (usage != null) metrics.pushCpu(systemHostId, usage);
    if (Number.isFinite(Number(info.uptime?.seconds))) metrics.pushUptime(systemHostId, info.uptime.seconds);
    res.json({ ok: true, hostId: systemHostId, history: metrics.history(systemHostId), ...info });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to fetch system information" });
  }
});

const geodashLocationCache = new Map();
const GEODASH_LOCATION_TTL_MS = 6 * 60 * 60 * 1000;
let geodashOriginIpCache = { ip: "", expiresAt: 0 };

function isPrivateIpv4(value) {
  const parts = String(value || "").split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second] = parts;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168) || (first === 169 && second === 254);
}

function isPublicIpv4(value) {
  const parts = String(value || "").split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [first, second, third] = parts;
  return !(
    first === 0 || first === 10 || first === 127 || first >= 224 ||
    (first === 169 && second === 254) ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 192 && second === 0 && third === 2) ||
    (first === 198 && (second === 18 || second === 19 || (second === 51 && third === 100))) ||
    (first === 203 && second === 0 && third === 113)
  );
}

async function getGeodashLocation(ip) {
  if (!isPublicIpv4(ip)) return null;
  const cached = geodashLocationCache.get(ip);
  if (cached && cached.expiresAt > Date.now()) return cached.location;
  let location = null;
  try {
    const response = await fetch(`https://ipwho.is/${encodeURIComponent(ip)}`, { signal: AbortSignal.timeout(4500) });
    if (response.ok) {
      const data = await response.json();
      const latitude = Number(data.latitude);
      const longitude = Number(data.longitude);
      if (data.success !== false && Number.isFinite(latitude) && Number.isFinite(longitude)) {
        location = {
          latitude,
          longitude,
          city: String(data.city || ""),
          region: String(data.region || ""),
          country: String(data.country || ""),
          countryCode: String(data.country_code || ""),
          isp: String(data.connection?.isp || "")
        };
      }
    }
  } catch (_) {}

  if (!location) {
    try {
      const response = await fetch(`http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,message,country,countryCode,regionName,city,lat,lon,isp,org`, { signal: AbortSignal.timeout(4500) });
      if (response.ok) {
        const data = await response.json();
        const latitude = Number(data.lat);
        const longitude = Number(data.lon);
        if (data.status === "success" && Number.isFinite(latitude) && Number.isFinite(longitude)) {
          location = {
            latitude,
            longitude,
            city: String(data.city || ""),
            region: String(data.regionName || ""),
            country: String(data.country || ""),
            countryCode: String(data.countryCode || ""),
            isp: String(data.isp || data.org || "")
          };
        }
      }
    } catch (_) {}
  }
  geodashLocationCache.set(ip, {
    location,
    expiresAt: Date.now() + (location ? GEODASH_LOCATION_TTL_MS : 60 * 1000)
  });
  if (location) location.accuracy = "Approximate public-IP geolocation";
  return location;
}

async function getGeodashOriginIp() {
  if (geodashOriginIpCache.expiresAt > Date.now()) return geodashOriginIpCache.ip;
  let ip = "";
  try {
    const response = await fetch("https://api.ipify.org", { signal: AbortSignal.timeout(3500) });
    if (response.ok) {
      const candidate = (await response.text()).trim();
      if (isPublicIpv4(candidate)) ip = candidate;
    }
  } catch (_) {}
  geodashOriginIpCache = { ip, expiresAt: Date.now() + (ip ? 10 * 60 * 1000 : 60 * 1000) };
  return ip;
}

app.get("/api/geodash", requireAuth, async (req, res) => {
  try {
    const hosts = await Promise.all(hostManager.statuses().map(async (host) => {
      metrics.pushSignal(host.id, host.status);
      const result = {
        id: host.id,
        label: host.label || host.SSH_HOST || "SSH host",
        configuredUser: host.SSH_USERNAME || "",
        status: host.status,
        active: Boolean(host.active),
        connectedAt: host.connectedAt || null,
        address: host.SSH_HOST ? `${host.SSH_HOST}${host.SSH_PORT && Number(host.SSH_PORT) !== 22 ? `:${host.SSH_PORT}` : ""}` : "",
        ip: isPublicIpv4(host.SSH_HOST) ? host.SSH_HOST : "",
        country: "",
        countryCode: "",
        accesses: [],
        uptime: "",
        history: metrics.history(host.id).signal,
        activity: metrics.history(host.id).signal
      };
      if (host.status !== "connected") return result;

      try {
        const entry = hostManager.entry(host.id);
        if (!entry) return result;
        const command = [
          "echo '===PUBLIC_IP==='",
          "curl -4 -fsS --max-time 3 https://api.ipify.org 2>/dev/null || true",
          "echo '===UPTIME==='",
          "uptime -p 2>/dev/null || uptime 2>/dev/null || true",
          "echo '===SSH_SESSIONS==='",
          "who -u 2>/dev/null | head -n 40 || true"
        ].join("; ");
        const system = await entry.ssh.exec(command, { timeout: 8000 });
        let section = "";
        const sections = {};
        for (const line of String(system.stdout || "").split(/\r?\n/)) {
          const marker = line.match(/^===([A-Z_]+)===$/);
          if (marker) { section = marker[1]; sections[section] = []; }
          else if (section) sections[section].push(line.trim());
        }
        const discoveredIp = (sections.PUBLIC_IP || []).find(Boolean) || "";
        if (isPublicIpv4(discoveredIp)) result.ip = discoveredIp;
        result.uptime = (sections.UPTIME || []).find(Boolean) || "Unavailable";
        result.accesses = parseActiveSshSessions((sections.SSH_SESSIONS || []).join("\n"));
      } catch (_) {
        result.uptime = "Unavailable";
      }

      if (!result.ip && host.SSH_HOST) {
        try {
          const resolved = await dns.lookup(host.SSH_HOST, { family: 4 });
          if (isPublicIpv4(resolved.address)) result.ip = resolved.address;
        } catch (_) {}
      }
      return result;
    }));

    const requestedPublicIp = String(req.query.publicIp || "").trim();
    const originIp = isPublicIpv4(requestedPublicIp) ? requestedPublicIp : await getGeodashOriginIp();
    const localIps = String(req.query.localIps || "")
      .split(",")
      .map((ip) => ip.trim())
      .filter(isPrivateIpv4)
      .filter((ip, index, ips) => ips.indexOf(ip) === index)
      .slice(0, 8);
    const locationIps = Array.from(new Set([
      ...hosts.map((host) => host.ip),
      ...hosts.flatMap((host) => host.accesses.map((access) => access.source))
    ].filter(isPublicIpv4)));
    const [originLocation, ...hostAndAccessLocations] = await Promise.all([
      getGeodashLocation(originIp),
      ...locationIps.map((ip) => getGeodashLocation(ip))
    ]);
    const locationByIp = new Map(locationIps.map((ip, index) => [ip, hostAndAccessLocations[index]]));
    hosts.forEach((host) => {
      host.location = locationByIp.get(host.ip) || null;
      host.country = host.location?.country || "";
      host.countryCode = host.location?.countryCode || "";
      host.accesses = host.accesses.map((access) => ({
        ...access,
        location: locationByIp.get(access.source) || null
      }));
    });
    res.json({
      ok: true,
      updatedAt: new Date().toISOString(),
      origin: {
        label: "This device",
        ip: originIp,
        publicIp: originIp,
        localIps,
        location: originLocation,
        country: originLocation?.country || "",
        countryCode: originLocation?.countryCode || "",
        accuracy: originLocation?.accuracy || "Approximate public-IP geolocation"
      },
      hosts
    });
  } catch (_) {
    res.status(500).json({ ok: false, message: "Failed to load GeoDash data" });
  }
});

const vncTickets = new Map();

app.get("/api/vnc/ports", requireAuth, async (req, res) => {
  const hostId = hostIdFor(req);
  const entry = hostManager.entry(hostId);
  if (!entry || entry.ssh.getStatus().status !== "connected") {
    return res.status(503).json({ ok: false, message: "SSH not connected" });
  }

  try {
    const command = "if command -v ss >/dev/null 2>&1; then ss -ltnH 2>/dev/null | awk '{print $4}'; elif command -v netstat >/dev/null 2>&1; then netstat -ltn 2>/dev/null | awk 'NR > 2 {print $4}'; fi";
    const result = await entry.ssh.exec(command, { timeout: 8000 });
    const ports = Array.from(new Set(
      String(result.stdout || "").split(/\r?\n/).flatMap((address) => {
        const match = address.trim().match(/:(\d{1,5})$/);
        if (!match) return [];
        const port = Number(match[1]);
        return port >= 5900 && port <= 5999 ? [port] : [];
      })
    )).sort((a, b) => a - b);
    res.json({ ok: true, hostId, ports });
  } catch (_) {
    res.status(500).json({ ok: false, message: "Failed to detect active VNC ports" });
  }
});

app.post("/api/vnc/ticket", requireAuth, (req, res) => {
  const rawPort = req.body && req.body.port;
  const port = rawPort === undefined ? 5900 : Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return res.status(400).json({ ok: false, message: "Invalid VNC port (1-65535)" });
  }
  const vncHostId = hostIdFor(req);
  const vncEntry = hostManager.entry(vncHostId);
  if (!vncEntry || vncEntry.ssh.getStatus().status !== "connected") {
    return res.status(503).json({ ok: false, message: "SSH not connected" });
  }

  const now = Date.now();
  for (const [key, ticket] of vncTickets) {
    if (ticket.expiresAt <= now) vncTickets.delete(key);
  }
  const ticket = crypto.randomBytes(24).toString("hex");
  vncTickets.set(ticket, { port, hostId: vncEntry.id, expiresAt: now + 30000 });
  res.json({ ok: true, ticket, hostId: vncEntry.id });
});

const server = http.createServer(app);

const wss = new WebSocketServer({ noServer: true });
const vncWss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const security = (() => { try { return readSecurity(); } catch (_) { return { requireLogin: false }; } })();
  if (security.requireLogin && !hasValidSession(req)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const pathname = (req.url || "").split("?")[0];
  const target = pathname === "/ws/terminal" ? wss : pathname === "/ws/vnc" ? vncWss : null;
  if (!target) {
    socket.destroy();
    return;
  }
  target.handleUpgrade(req, socket, head, (ws) => target.emit("connection", ws, req));
});

vncWss.on("connection", (ws, req) => {
  const origin = req.headers.origin;
  const host = req.headers.host;
  if (!origin || !host || new URL(origin).host !== host) {
    ws.close(1008, "Invalid origin");
    return;
  }

  const requestUrl = new URL(req.url || "/", `http://${host}`);
  const token = requestUrl.searchParams.get("ticket");
  const ticket = token && vncTickets.get(token);
  if (!ticket || ticket.expiresAt <= Date.now()) {
    if (token) vncTickets.delete(token);
    ws.close(1008, "Invalid or expired VNC ticket");
    return;
  }
  vncTickets.delete(token);

  let channel = null;
  const closeWithError = (reason) => {
    if (ws.readyState === WebSocket.OPEN) ws.close(1011, reason);
  };
  ws.on("message", (data) => {
    if (!channel || channel.destroyed) return;
    channel.write(Buffer.isBuffer(data) ? data : Buffer.from(data));
  });
  ws.on("close", () => channel?.destroy());
  ws.on("error", () => channel?.destroy());

  try {
    const vncHost = hostManager.entry(ticket.hostId);
    if (!vncHost) throw new Error("SSH not connected");
    vncHost.ssh.ensureConnected().forwardOut("127.0.0.1", 0, "127.0.0.1", ticket.port, (err, stream) => {
      if (err) {
        closeWithError("Failed to open VNC tunnel");
        return;
      }
      channel = stream;
      stream.on("data", (data) => {
        if (ws.readyState !== WebSocket.OPEN) return stream.destroy();
        if (ws.bufferedAmount > 16 * 1024 * 1024) {
          ws.close(1013, "VNC connection too slow");
          stream.destroy();
          return;
        }
        ws.send(data, { binary: true }, (sendError) => {
          if (sendError) stream.destroy();
        });
      });
      stream.on("error", () => closeWithError("VNC connection dropped"));
      stream.on("close", () => {
        if (ws.readyState === WebSocket.OPEN) ws.close(1000, "VNC server closed the connection");
      });
    });
  } catch (_) {
    closeWithError("SSH not connected");
  }
});

wss.on("connection", async (ws, req) => {
  const requestUrl = new URL(req.url || "/", "http://localhost");
  const sessionId = requestUrl.searchParams.get("sessionId") || defaultTerminalSessionId;
  const sessionEntry = terminalSessions.get(sessionId);
  if (!sessionEntry) {
    ws.send("\r\n[SSH ERROR] Terminal session not found\r\n");
    ws.close();
    return;
  }
  const terminalSession = sessionEntry.session;

  const sessionHost = sessionEntry.hostId ? hostManager.entries.get(sessionEntry.hostId) : null;
  const st = terminalSession.sshManager.getStatus();
  const isConfigured = Boolean(st.sshHost && st.sshUsername) && (!sessionEntry.hostId || Boolean(sessionHost));
  if (!isConfigured) {
    ws.send("\r\n[SSH] Not configured.\r\n");
    ws.close();
    return;
  }
  if (st.status !== "connected") {
    ws.send("\r\n[SSH] SSH not connected.\r\n");
    ws.close();
    return;
  }

  const queued = [];
  let attached = false;
  let closed = false;

  const handleInput = (msg) => {
    try {
      const text = msg.toString();
      if (text.startsWith("{")) {
        const data = JSON.parse(text);
        if (data.type === "resize" && data.cols && data.rows) {
          terminalSession.resize(data.cols, data.rows);
          return;
        }
        if (data.type === "input" && typeof data.data === "string") {
          terminalSession.write(data.data);
          return;
        }
        if (data.type === "clear") {
          terminalSession.clearBuffer();
          return;
        }
      }
      terminalSession.write(text);
    } catch (_) {
      try { terminalSession.write(msg.toString()); } catch (_) {}
    }
  };

  ws.on("message", (msg) => {
    if (!attached) {
      if (queued.length < 500) queued.push(msg);
      return;
    }
    handleInput(msg);
  });
  ws.on("close", () => {
    closed = true;
    terminalSession.detach(ws);
  });
  ws.on("error", () => terminalSession.detach(ws));

  if (requestUrl.searchParams.get("reset") === "1") terminalSession.reset();

  const ok = await terminalSession.attach(ws);
  if (!ok || closed) return;

  attached = true;
  for (const msg of queued) handleInput(msg);
  queued.length = 0;
});

function applySettingsUpdates(updates, targetHostId) {
  const current = readConfig();
  const next = { ...current };
  const allowed = ["PORT", "ADMIN_API_KEY", "NGROK_AUTHTOKEN"];
  const sensitive = ["ADMIN_API_KEY", "NGROK_AUTHTOKEN"];
  for (const k of allowed) {
    if (Object.prototype.hasOwnProperty.call(updates, k)) {
      next[k] = sensitive.includes(k) ? unmaskValue(updates[k], current[k]) : updates[k];
    }
  }

  const newPort = next.PORT !== undefined ? validatePort(next.PORT) : config.PORT;
  if (newPort) {
    next.PORT = newPort;
  } else if (next.PORT !== undefined) {
    delete next.PORT;
  }

  if (next.ADMIN_API_KEY !== undefined) next.ADMIN_API_KEY = sanitizeString(next.ADMIN_API_KEY, 256);
  if (next.NGROK_AUTHTOKEN !== undefined) next.NGROK_AUTHTOKEN = sanitizeString(next.NGROK_AUTHTOKEN, 256);

  writeConfig(next);
  Object.assign(config, next);

  const hostUpdates = {};
  for (const k of HOST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(updates, k)) hostUpdates[k] = updates[k];
  }
  if (Object.keys(hostUpdates).length) {
    if (hostUpdates.SSH_HOST !== undefined) {
      const h = validateHost(hostUpdates.SSH_HOST);
      if (h) hostUpdates.SSH_HOST = h;
    }
    if (hostUpdates.SSH_PORT !== undefined) {
      const p = validatePort(hostUpdates.SSH_PORT);
      if (p) hostUpdates.SSH_PORT = p;
    }
    if (hostUpdates.SSH_USERNAME !== undefined) {
      const u = validateUsername(hostUpdates.SSH_USERNAME);
      if (u !== null) hostUpdates.SSH_USERNAME = u;
    }
    if (hostUpdates.SSH_PASSWORD !== undefined) hostUpdates.SSH_PASSWORD = sanitizeString(hostUpdates.SSH_PASSWORD);
    if (hostUpdates.SSH_PRIVATE_KEY_PATH !== undefined) hostUpdates.SSH_PRIVATE_KEY_PATH = sanitizeString(hostUpdates.SSH_PRIVATE_KEY_PATH);
    if (hostUpdates.SSH_PRIVATE_KEY !== undefined) hostUpdates.SSH_PRIVATE_KEY = sanitizeString(hostUpdates.SSH_PRIVATE_KEY, 4096);
    if (hostUpdates.SSH_NO_AUTH !== undefined) hostUpdates.SSH_NO_AUTH = hostUpdates.SSH_NO_AUTH === true || hostUpdates.SSH_NO_AUTH === "true";

    const activeId = targetHostId && hostManager.entry(targetHostId)
      ? targetHostId
      : hostManager.getActiveId();
    if (activeId) hostManager.update(activeId, hostUpdates);
    else hostManager.add(hostUpdates);
    rebindPendingTerminalSessions();
  }
}

app.get("/api/settings", requireAuth, (_req, res) => {
  res.json({ ok: true, settings: maskConfig(readConfig()) });
});

app.get("/api/security/state", (req, res) => {
  let security;
  try { security = readSecurity(); } catch (_) { security = { requireLogin: false }; }
  res.json({
    ok: true,
    requireLogin: !!security.requireLogin,
    authenticated: !security.requireLogin || hasValidSession(req)
  });
});

app.post("/api/login", (req, res) => {
  const password = req.body && req.body.password !== undefined ? String(req.body.password) : "";
  if (!verifyAppPassword(password)) {
    return res.status(401).json({ ok: false, message: "Invalid password" });
  }
  createLoginSession(req, res);
  res.json({ ok: true, message: "Login successful" });
});

app.post("/api/logout", (req, res) => {
  const token = parseCookies(req.headers && req.headers.cookie)[SESSION_COOKIE];
  if (token) loginSessions.delete(token);
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.json({ ok: true, message: "Logged out" });
});

app.get("/api/security", requireAuth, (_req, res) => {
  const security = readSecurity();
  res.json({
    ok: true,
    requireLogin: !!security.requireLogin,
    password: security.password || ""
  });
});

app.post("/api/security", requireAuth, (req, res) => {
  try {
    const body = req.body || {};
    const current = readSecurity();
    const requireLogin = body.requireLogin === true || body.requireLogin === "true";
    let password = current.password;
    if (body.password !== undefined) password = sanitizeString(body.password, 128);
    writeSecurity({ requireLogin, password });

    clearLoginSessions(res);
    res.json({ ok: true, message: "Security settings saved", requireLogin });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to save security settings" });
  }
});

app.post("/api/settings", requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const updates = {};
    const keys = ["PORT", "SSH_HOST", "SSH_PORT", "SSH_USERNAME", "SSH_PASSWORD", "SSH_PRIVATE_KEY_PATH", "SSH_PRIVATE_KEY", "SSH_NO_AUTH", "ADMIN_API_KEY", "NGROK_AUTHTOKEN"];
    for (const k of keys) {
      if (b[k] !== undefined) updates[k] = b[k];
    }
    applySettingsUpdates(updates, b.hostId);

    const hostId = b.hostId && hostManager.entry(b.hostId) ? String(b.hostId) : hostManager.getActiveId();
    let result = { ok: false };
    let status = hostManager.activeStatus();
    if (hostId && hostManager.entry(hostId)) {
      result = await hostManager.reconnect(hostId);
      status = hostManager.entry(hostId).ssh.getStatus();
    }
    res.json({
      ok: true,
      hostId,
      message: result.ok ? "Settings saved and SSH connected." : "Settings saved, SSH not connected.",
      sshOk: !!result.ok,
      status,
      hosts: hostManager.statuses()
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err && err.message ? err.message : "Failed to save settings" });
  }
});

app.get("/api/hosts", requireAuth, (_req, res) => {
  res.json({ ok: true, activeHostId: hostManager.getActiveId(), hosts: hostManager.statuses() });
});

app.post("/api/hosts", requireAuth, async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const host = hostManager.add(body);
    rebindPendingTerminalSessions();

    let started = false;
    if (body.connect !== false) {
      started = true;
      hostManager
        .start(host.id)
        .then((r) => console.log(`[SSH] ${host.label}: ${r && r.ok ? "connected" : r && r.message ? r.message : "not connected"}`))
        .catch(() => {});
    }
    const entry = hostManager.entry(host.id);
    res.status(201).json({
      ok: true,
      host: maskHost(host),
      activeHostId: hostManager.getActiveId(),
      hosts: hostManager.statuses(),
      sshOk: false,
      status: entry ? entry.ssh.getStatus() : null,
      message: started ? "Host added, connecting..." : "Host added."
    });
  } catch (err) {
    res.status(400).json({ ok: false, message: err && err.message ? err.message : "Failed to add host" });
  }
});

app.post("/api/hosts/:id", requireAuth, async (req, res) => {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const host = hostManager.update(req.params.id, body);
    rebindPendingTerminalSessions();

    const touchesConnection = HOST_KEYS.some((key) => body[key] !== undefined);
    let reconnecting = false;
    if (touchesConnection && body.connect !== false) {
      reconnecting = true;
      hostManager
        .reconnect(host.id)
        .then((r) => console.log(`[SSH] ${host.label}: ${r && r.ok ? "connected" : r && r.message ? r.message : "not connected"}`))
        .catch(() => {});
    }
    const entry = hostManager.entry(host.id);
    res.json({
      ok: true,
      host: maskHost(host),
      activeHostId: hostManager.getActiveId(),
      hosts: hostManager.statuses(),
      sshOk: false,
      status: reconnecting ? (entry ? entry.ssh.getStatus() : null) : undefined,
      message: reconnecting ? "Host saved, connecting..." : "Host saved."
    });
  } catch (err) {
    const status = err && /not found/i.test(err.message) ? 404 : 400;
    res.status(status).json({ ok: false, message: err && err.message ? err.message : "Failed to save host" });
  }
});

app.delete("/api/hosts/:id", requireAuth, async (req, res) => {
  try {
    const host = hostManager.remove(req.params.id);
    await runtimeManager.closeHost(host.id);
    closeTerminalSessionsOfHost(host.id);
    res.json({
      ok: true,
      host: maskHost(host),
      activeHostId: hostManager.getActiveId(),
      hosts: hostManager.statuses(),
      message: `Host ${host.label} removed`
    });
  } catch (err) {
    res.status(err && /not found/i.test(err.message) ? 404 : 500).json({
      ok: false,
      message: err && err.message ? err.message : "Failed to remove host"
    });
  }
});

app.post("/api/hosts/:id/connect", requireAuth, async (req, res) => {
  try {
    const entry = hostManager.entry(req.params.id);
    if (!entry) return res.status(404).json({ ok: false, message: "Host not found" });

    hostManager.reconnect(req.params.id).catch(() => {});
    res.json({
      ok: true,
      message: "Connecting SSH",
      status: entry.ssh.getStatus(),
      hosts: hostManager.statuses()
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: err && err.message ? err.message : "Failed to connect host" });
  }
});

app.post("/api/hosts/:id/disconnect", requireAuth, async (req, res) => {
  try {
    await hostManager.stop(req.params.id);
    const entry = hostManager.entry(req.params.id);
    res.json({
      ok: true,
      message: "SSH disconnected",
      status: entry ? entry.ssh.getStatus() : null,
      hosts: hostManager.statuses()
    });
  } catch (err) {
    res.status(err && /not found/i.test(err.message) ? 404 : 500).json({
      ok: false,
      message: err && err.message ? err.message : "Failed to disconnect host"
    });
  }
});

app.post("/api/hosts/:id/activate", requireAuth, (req, res) => {
  try {
    hostManager.setActive(req.params.id);
    const entry = hostManager.entry(req.params.id);
    res.json({
      ok: true,
      activeHostId: hostManager.getActiveId(),
      hosts: hostManager.statuses(),
      status: entry ? entry.ssh.getStatus() : hostManager.activeStatus(),
      message: "Active host changed"
    });
  } catch (err) {
    res.status(err && /not found/i.test(err.message) ? 404 : 500).json({
      ok: false,
      message: err && err.message ? err.message : "Failed to change active host"
    });
  }
});

app.post("/api/settings/reset", requireAuth, async (_req, res) => {
  try {
    await hostManager.stopAll();
    const cfg = readConfig();
    cfg.HOSTS = [];
    cfg.ACTIVE_HOST_ID = "";
    for (const k of HOST_KEYS) cfg[k] = DEFAULT_CONFIG[k];
    for (const k of ["PORT", "ADMIN_API_KEY", "NGROK_AUTHTOKEN", "EXPOSED_PORTS", "TUNNELS"]) {
      cfg[k] = DEFAULT_CONFIG[k];
    }
    writeConfig(cfg);
    Object.assign(config, readConfig());
    hostManager.sync();

    for (const entry of Array.from(terminalSessions.values())) {
      entry.session.close();
      terminalSessions.delete(entry.id);
    }
    terminalSessionSequence = 0;
    defaultTerminalSessionId = createTerminalSession("").id;

    res.json({ ok: true, message: "Setup reset. All fields cleared.", status: hostManager.activeStatus(), hosts: [] });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to reset setup" });
  }
});

app.get("/api/env", requireAuth, (_req, res) => {
  res.json({ ok: true, env: readEnv(), list: readEnvList(), path: paths.env });
});

app.post("/api/env", requireAuth, (req, res) => {
  try {
    const key = String((req.body && req.body.key) || "").trim();
    if (!key) return res.status(400).json({ ok: false, message: "Missing env key" });
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) return res.status(400).json({ ok: false, message: "Invalid env key" });
    const value = req.body && req.body.value !== undefined ? String(req.body.value) : "";
    const type = req.body && req.body.type === "secret" ? "secret" : "config";
    const current = readEnvList();
    const next = current.filter((e) => e.key !== key).concat([{ key, value, type }]);
    writeEnv(next);
    try { process.env[key] = value; } catch (_) {}
    res.json({ ok: true, env: readEnv(), list: readEnvList() });
  } catch (err) { res.status(500).json({ ok: false, message: "Failed to save env" }); }
});

app.delete("/api/env", requireAuth, (req, res) => {
  try {
    const key = String((req.body && req.body.key) || (req.query && req.query.key) || "").trim();
    if (!key) return res.status(400).json({ ok: false, message: "Missing env key" });
    writeEnv(readEnvList().filter((e) => e.key !== key));
    try { delete process.env[key]; } catch (_) {}
    res.json({ ok: true, env: readEnv(), list: readEnvList() });
  } catch (err) { res.status(500).json({ ok: false, message: "Failed to delete env" }); }
});

app.post("/api/env/import", requireAuth, (req, res) => {
  try {
    let content = "";
    if (typeof (req.body && req.body.content) === "string") content = req.body.content;
    else if (req.body && typeof req.body === "object" && req.body.env && typeof req.body.env === "object") {
      return res.json(importEnvObject(req.body.env));
    } else if (req.body && typeof req.body === "object") content = JSON.stringify(req.body);
    if (!content.trim()) return res.status(400).json({ ok: false, message: "Env content is empty" });
    const trimmed = content.trim();
    let parsed = {};
    if (trimmed.startsWith("{")) {
      try { parsed = JSON.parse(trimmed); } catch (_) { return res.status(400).json({ ok: false, message: "Invalid JSON env format" }); }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return res.status(400).json({ ok: false, message: "Invalid env object" });
    } else parsed = parseEnv(trimmed);
    return res.json(importEnvObject(parsed));
  } catch (err) { res.status(500).json({ ok: false, message: "Failed to import env" }); }
});

function importEnvObject(parsed) {
  const merged = readEnvList().slice();
  const imported = [];
  for (const [rawKey, rawValue] of Object.entries(parsed || {})) {
    const key = String(rawKey).trim();
    if (!key || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    const value = rawValue === undefined || rawValue === null ? "" : (typeof rawValue === "string" ? rawValue : JSON.stringify(rawValue));
    const idx = merged.findIndex((e) => e.key === key);
    if (idx >= 0) merged[idx] = { key, value, type: merged[idx].type === "secret" ? "secret" : "config" }; else merged.push({ key, value, type: "config" });
    try { process.env[key] = value; } catch (_) {}
    imported.push(key);
  }
  if (!imported.length) return { ok: false, message: "No env keys found" };
  writeEnv(merged);
  return { ok: true, imported, env: readEnv(), list: readEnvList() };
}

app.post("/api/settings/import", requireAuth, async (req, res) => {
  try {
    let content = "";
    if (typeof req.body?.content === "string") content = req.body.content;
    else if (req.body && typeof req.body === "object") content = JSON.stringify(req.body);
    if (!content.trim()) return res.status(400).json({ ok: false, message: "Configuration content is empty" });

    let parsed = {};
    try {
      parsed = JSON.parse(content);
    } catch (_) {
      return res.status(400).json({ ok: false, message: "Invalid JSON format" });
    }

    const keys = ["PORT", "SSH_HOST", "SSH_PORT", "SSH_USERNAME", "SSH_PASSWORD", "SSH_PRIVATE_KEY_PATH", "SSH_PRIVATE_KEY", "SSH_NO_AUTH", "ADMIN_API_KEY", "NGROK_AUTHTOKEN"];
    const updates = {};
    for (const k of keys) if (parsed[k] !== undefined) updates[k] = parsed[k];

    let importedHosts = 0;
    if (Array.isArray(parsed.HOSTS)) {
      for (const raw of parsed.HOSTS) {
        try {
          hostManager.add(raw);
          importedHosts += 1;
        } catch (_) {

        }
      }
    }
    if (Object.keys(updates).length === 0 && !importedHosts) {
      return res.status(400).json({ ok: false, message: "No configuration keys found" });
    }

    applySettingsUpdates(updates, req.body && req.body.hostId);
    const hostId = hostManager.getActiveId();
    let result = { ok: false };
    let status = hostManager.activeStatus();
    if (hostId) {
      result = await hostManager.reconnect(hostId);
      status = hostManager.entry(hostId).ssh.getStatus();
    }
    res.json({
      ok: true,
      message: result.ok ? "Env imported and SSH connected." : "Env imported, SSH not connected.",
      imported: [...Object.keys(updates), ...(importedHosts ? ["HOSTS"] : [])],
      sshOk: !!result.ok,
      status,
      hosts: hostManager.statuses()
    });
  } catch (err) {
    res.status(500).json({ ok: false, message: "Failed to import configuration" });
  }
});

app.use((err, req, res, next) => {
  if (err && err instanceof multer.MulterError) {
    const message = err.code === "LIMIT_FILE_SIZE"
      ? "File too large (maximum 1 GB)"
      : err.code === "LIMIT_FILE_COUNT"
        ? "Too many files selected"
        : err.message || "Upload failed";
    if (!res.headersSent) return res.status(400).json({ ok: false, message });
    return res.end();
  }
  if (res.headersSent) return next(err);
  console.error("[HTTP] Unhandled error:", err && err.stack ? err.stack : err);
  res.status(500).json({ ok: false, message: "Internal server error" });
});

let listening = false;
let listenPromise = null;
let stopPromise = null;

function serverInfo() {
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : activePort;
  return {
    app,
    server,
    port,
    url: `http://localhost:${port}`,
    close: (options) => stopServer(options)
  };
}

function startServer(options = {}) {
  if (listening) return Promise.resolve(serverInfo());
  if (listenPromise) return listenPromise;

  let port = activePort;
  if (options.port !== undefined) {
    if (Number(options.port) === 0) {
      port = 0;
    } else {
      const requestedPort = validatePort(options.port);
      if (!requestedPort) throw new Error("Invalid port (1-65535)");
      port = requestedPort;
    }
  }
  const host = typeof options.host === "string" && options.host.trim() ? options.host.trim() : undefined;
  activePort = port;

  listenPromise = new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off("listening", onListening);
      listenPromise = null;
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      listening = true;
      listenPromise = null;
      const address = server.address();
      if (address && typeof address === "object") activePort = address.port;
      console.log(`[HTTP] Server running at http://localhost:${activePort}`);
      rebindPendingTerminalSessions();
      if (options.autoConnect !== false) {
        hostManager.startAll().catch((err) => {
          console.error("[SSH] Initial start failed:", err.message);
        });
        if (!hostManager.getActiveId()) {
          console.log("[SSH] No host configured yet ? add one in the dashboard settings.");
        } else {
          console.log(`[SSH] Connecting ${hostManager.list().length} host(s)...`);
        }
      }
      resolve(serverInfo());
    };
    server.once("error", onError);
    server.once("listening", onListening);
    if (host) server.listen(port, host);
    else server.listen(port);
  });
  return listenPromise;
}

async function stopServer(options = {}) {
  if (stopPromise) return stopPromise;
  stopPromise = (async () => {
    if (options.signal) console.log(`[APP] Received ${options.signal}, shutting down...`);
    for (const client of wss.clients) {
      try { client.terminate(); } catch (_) {}
    }
    for (const client of vncWss.clients) {
      try { client.terminate(); } catch (_) {}
    }
    if (server.listening) {
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          try {
            if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          } catch (_) {}
          done();
        }, 1500);
        if (timer.unref) timer.unref();
        server.close(done);
        try {
          if (typeof server.closeIdleConnections === "function") server.closeIdleConnections();
        } catch (_) {}
      });
    }
    try { metrics.flush(); } catch (_) {}
    try { await projectTunnelManager.disconnect(); } catch (_) {}
    await hostManager.stopAll();
    listening = false;
    listenPromise = null;
    if (options.exitProcess) process.exit(0);
  })();
  try {
    return await stopPromise;
  } finally {
    stopPromise = null;
  }
}

if (require.main === module) {
  const handleSignal = (signal) => {
    stopServer({ signal, exitProcess: true }).catch((err) => {
      console.error("Shutdown error:", err);
      process.exit(1);
    });
  };
  process.on("SIGINT", () => handleSignal("SIGINT"));
  process.on("SIGTERM", () => handleSignal("SIGTERM"));
  startServer().catch((err) => {
    console.error("[HTTP] Failed to start server:", err && err.message ? err.message : err);
    process.exit(1);
  });
}

module.exports = {
  app,
  server,
  startServer,
  stopServer,
  serverInfo,
  hostManager,
  runtimeManager,
  projectTunnelManager,
  closeTerminalSessionsOfHost,
  rebindPendingTerminalSessions,
  config,
  sshConfig,
  paths
};
