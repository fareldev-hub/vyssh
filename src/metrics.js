"use strict";

// Rolling chart history persisted next to the other app data (metrics.json)
// so the CPU and connection-signal charts survive a restart.
//
// Each host keeps its own fixed-length window (CPU_MAX / SIGNAL_MAX samples).
// When the window is full only the oldest sample is dropped per push — the
// line keeps scrolling smoothly instead of resetting to zero all at once.
//
// Samples are taken server-side (one per poll, throttled) so every browser
// tab sees the same chart and no client can double-count.

const fs = require("fs");
const { paths, ensureDataDir } = require("./paths");

const CPU_MAX = 30;
const SIGNAL_MAX = 40;
const UPTIME_MAX = 30;

// A sample is recorded at most once per interval per host, even when several
// dashboard tabs poll the same endpoint at the same time.
const CPU_MIN_INTERVAL = 8000;
const SIGNAL_MIN_INTERVAL = 4000;

const SAVE_DELAY = 3000;
const MAX_HOSTS = 32;

const FILE = paths.metrics;

const state = { hosts: {} };
const lastPushAt = new Map();
let saveTimer = null;

function clamp01(value, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

function sanitize(list, max) {
  if (!Array.isArray(list)) return [];
  return list
    .map((value) => (Number.isFinite(Number(value)) ? clamp01(value, NaN) : NaN))
    .filter((value) => Number.isFinite(value))
    .slice(-max);
}

function load() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8"));
    const hosts = raw && typeof raw.hosts === "object" && !Array.isArray(raw.hosts) ? raw.hosts : {};
    for (const [id, entry] of Object.entries(hosts)) {
      if (!entry || typeof entry !== "object") continue;
      const cpu = sanitize(entry.cpu, CPU_MAX);
      const signal = sanitize(entry.signal, SIGNAL_MAX);
      const uptime = sanitizeUptime(entry.uptime, UPTIME_MAX);
      if (cpu.length || signal.length || uptime.length) state.hosts[id] = { cpu, signal, uptime };
    }
  } catch (_) {
    // First run or unreadable file: start with empty charts.
  }
}

function sanitizeUptime(list, max) {
  if (!Array.isArray(list)) return [];
  return list
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value >= 0)
    .slice(-max);
}

function save() {
  try {
    ensureDataDir();
    const tmp = `${FILE}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ hosts: state.hosts }) + "\n", "utf8");
    try { fs.chmodSync(tmp, 0o600); } catch (_) {}
    fs.renameSync(tmp, FILE);
  } catch (_) {
    // Never let chart persistence break a request; the next push retries.
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    save();
  }, SAVE_DELAY);
  if (typeof saveTimer.unref === "function") saveTimer.unref();
}

// Write any pending sample immediately (used on shutdown).
function flush() {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  save();
}

function entry(hostId) {
  const id = String(hostId || "default");
  if (!state.hosts[id]) state.hosts[id] = { cpu: [], signal: [], uptime: [] };
  // Keep the host list bounded, oldest first (object insertion order).
  const ids = Object.keys(state.hosts);
  if (ids.length > MAX_HOSTS) {
    for (const stale of ids.slice(0, ids.length - MAX_HOSTS)) delete state.hosts[stale];
  }
  return state.hosts[id];
}

function pushSample(hostId, key, max, value, minInterval) {
  const id = String(hostId || "default");
  const stamp = `${id}:${key}`;
  const now = Date.now();
  if (now - (lastPushAt.get(stamp) || 0) < minInterval) return false;
  lastPushAt.set(stamp, now);
  const host = entry(id);
  host[key].push(value);
  // Rolling window: only the samples that fell out of range are dropped.
  while (host[key].length > max) host[key].shift();
  scheduleSave();
  return true;
}

// usagePercent comes from the system info (0-100).
function pushCpu(hostId, usagePercent) {
  if (usagePercent == null || !Number.isFinite(Number(usagePercent))) return false;
  return pushSample(hostId, "cpu", CPU_MAX, clamp01(Number(usagePercent) / 100, 0), CPU_MIN_INTERVAL);
}

// Mirrors the dashboard's signal chart values.
function signalValue(status) {
  if (status === "connected") return 1;
  if (status === "connecting" || status === "reconnecting") return 0.5;
  return 0.08;
}

function pushUptime(hostId, uptimeSeconds) {
  const seconds = Number(uptimeSeconds);
  if (!Number.isFinite(seconds) || seconds < 0) return false;
  return pushSample(hostId, "uptime", UPTIME_MAX, seconds, CPU_MIN_INTERVAL);
}

function pushSignal(hostId, status) {
  if (typeof status !== "string" || !status) return false;
  return pushSample(hostId, "signal", SIGNAL_MAX, signalValue(status), SIGNAL_MIN_INTERVAL);
}

function history(hostId) {
  const id = String(hostId || "default");
  const host = state.hosts[id];
  return {
    cpu: host && host.cpu.length ? host.cpu.slice() : [],
    signal: host && host.signal.length ? host.signal.slice() : [],
    uptime: host && host.uptime ? host.uptime.slice(-UPTIME_MAX) : []
  };
}

load();

module.exports = {
  CPU_MAX,
  SIGNAL_MAX,
  UPTIME_MAX,
  pushCpu,
  pushUptime,
  pushSignal,
  signalValue,
  history,
  flush
};
