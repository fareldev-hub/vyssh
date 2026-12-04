#!/usr/bin/env node
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const net = require("net");
const http = require("http");
const { spawn, execFile, execFileSync } = require("child_process");
const readline = require("readline");

const pkg = require("../package.json");
const { readConfig, validatePort, buildSshConfig } = require("./config");

const runtime = require("./paths");
runtime.ensureDataDir();
runtime.migrateLegacyFiles();
const ROOT = runtime.ROOT;
const SERVER_ENTRY = path.join(ROOT, "src", "server.js");
const PID_FILE = runtime.paths.pid;
const LOG_FILE = runtime.paths.log;

const useColor = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;

function paint(open, close) {
  return (s) => (useColor ? `\u001b[${open}m${s}\u001b[${close}m` : String(s));
}

const bold = paint(1, 22);
const dim = paint(2, 22);
const fg = (r, g, b) => (s) => (useColor ? `\u001b[38;2;${r};${g};${b}m${s}\u001b[39m` : String(s));
const bg = (r, g, b) => (s) => (useColor ? `\u001b[48;2;${r};${g};${b}m${s}\u001b[49m` : String(s));

const C = {
  accent: fg(229, 229, 229),
  silver: fg(192, 192, 192),
  light: fg(255, 255, 255),
  ok: fg(229, 229, 229),
  yellow: fg(250, 204, 21),
  red: fg(248, 113, 113),
  gray: fg(150, 150, 150),
  text: fg(240, 240, 240),
  dark: fg(18, 18, 18),
  muted: fg(112, 112, 112),
  border: fg(74, 74, 74),
  empty: fg(46, 46, 46)
};

const PILL_BG = {
  ok: bg(229, 229, 229),
  warn: bg(250, 204, 21),
  bad: bg(248, 113, 113),
  idle: bg(74, 74, 74)
};

const LEVEL_KINDS = ["ok", "warn", "bad"];
const LEVEL_COLORS = [C.ok, C.yellow, C.red];

const GRADIENT_START = [192, 192, 192];    // silver
const GRADIENT_END = [128, 128, 128];     // dark gray
const LOGO_TOP = [192, 192, 192];         // silver
const LOGO_BOTTOM = [128, 128, 128];      // dark gray

const LOGO_W = 22;
const LOGO_H = 28;
const LOGO_T = 7;
const LOGO_GAP = 4;
const LOGO_EDGE = 2;
const LOGO_RADIUS = 5;

function glyphFilled(ch, x, y) {
  const half = LOGO_W / 2;
  const mid = Math.floor(LOGO_H / 2);
  const T = LOGO_T;
  if (ch === "H") {
    return x < T || x >= LOGO_W - T || (y >= mid - 3 && y < mid + 4);
  }
  if (ch === "S") {
    const top = y < T;
    const bottom = y >= LOGO_H - T;
    const center = y >= mid - 3 && y < mid + 4;
    const left = x < T && y < mid + 4;
    const right = x >= LOGO_W - T && y >= mid - 3;
    return top || bottom || center || left || right;
  }
  const sw = T + 1;
  const p = ch === "Y" ? Math.min(1, y / mid) : y / (LOGO_H - 1);
  const lx = Math.round(p * (half - sw / 2));
  return (x >= lx && x < lx + sw) || (x >= LOGO_W - lx - sw && x < LOGO_W - lx);
}

function roundedOut(x, y) {
  const r = LOGO_RADIUS;
  const cx = x < r ? r : x >= LOGO_W - r ? LOGO_W - 1 - r : null;
  const cy = y < r ? r : y >= LOGO_H - r ? LOGO_H - 1 - r : null;
  if (cx === null || cy === null) return false;
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy > r * r;
}

function buildLogoRaw() {
  const letters = ["V", "Y", "S", "S", "H"];
  const totalW = letters.length * LOGO_W + (letters.length - 1) * LOGO_GAP;
  const dots = Array.from({ length: LOGO_H }, () => new Array(totalW).fill(false));
  const dirs = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1]
  ];

  letters.forEach((ch, i) => {
    const ox = i * (LOGO_W + LOGO_GAP);
    const filled = (x, y) => x >= 0 && y >= 0 && x < LOGO_W && y < LOGO_H && glyphFilled(ch, x, y) && !roundedOut(x, y);
    for (let y = 0; y < LOGO_H; y++) {
      for (let x = 0; x < LOGO_W; x++) {
        if (!filled(x, y)) continue;
        let edge = false;
        for (let k = 1; k <= LOGO_EDGE && !edge; k++) {
          for (const [dx, dy] of dirs) {
            if (!filled(x + dx * k, y + dy * k)) {
              edge = true;
              break;
            }
          }
        }
        if (edge) dots[y][ox + x] = true;
      }
    }
  });

  const bitMap = [
    [0x01, 0x08],
    [0x02, 0x10],
    [0x04, 0x20],
    [0x40, 0x80]
  ];
  const charCols = Math.ceil(totalW / 2);
  const charRows = Math.ceil(LOGO_H / 4);
  const lines = [];
  for (let cy = 0; cy < charRows; cy++) {
    let s = "";
    for (let cx = 0; cx < charCols; cx++) {
      let code = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const row = dots[cy * 4 + dy];
          if (row && row[cx * 2 + dx]) code |= bitMap[dy][dx];
        }
      }
      s += code === 0 ? " " : String.fromCharCode(0x2800 + code);
    }
    lines.push(s);
  }
  return lines;
}

const LOGO_RAW = buildLogoRaw();
const LOGO_WIDTH = LOGO_RAW[0].length;

function logoLines() {
  const last = Math.max(LOGO_RAW.length - 1, 1);
  return LOGO_RAW.map((line, i) => {
    const t = i / last;
    const r = Math.round(LOGO_TOP[0] + (LOGO_BOTTOM[0] - LOGO_TOP[0]) * t);
    const g = Math.round(LOGO_TOP[1] + (LOGO_BOTTOM[1] - LOGO_TOP[1]) * t);
    const b = Math.round(LOGO_TOP[2] + (LOGO_BOTTOM[2] - LOGO_TOP[2]) * t);
    return fg(r, g, b)(line);
  });
}

const COMMANDS = [
  { id: "start", name: "start", aliases: ["run", "monitor", "m"] },
  { id: "background", name: "bg", aliases: ["background", "start-background", "daemon"] },
  { id: "stop", name: "stop", aliases: ["kill"] },
  { id: "restart", name: "restart", aliases: [] },
  { id: "status", name: "status", aliases: ["st"] },
  { id: "logs", name: "logs", aliases: ["log"] },
  { id: "uninstall", name: "uninstall", aliases: ["remove", "uninst"] },
  { id: "help", name: "help", aliases: ["h", "?"] },
  { id: "version", name: "version", aliases: ["v"] }
];

const HELP_ROWS = [
  { usage: "vyssh", alias: "monitor", desc: "Open the server and SSH monitor" },
  { usage: "vyssh start -b", alias: "bg", desc: "Start the server without the monitor" },
  { usage: "vyssh stop", alias: "kill", desc: "Stop the server" },
  { usage: "vyssh restart", alias: "-", desc: "Restart the server" },
  { usage: "vyssh status", alias: "st", desc: "Show the server status" },
  { usage: "vyssh logs [n]", alias: "log", desc: "Show the last n log lines (default 30)" },
  { usage: "vyssh uninstall", alias: "remove", desc: "Stop the server and remove the VySSH installation" },
  { usage: "vyssh help", alias: "-h", desc: "Show this help" },
  { usage: "vyssh version", alias: "-v", desc: "Show the version" }
];

const HELP_OPTIONS = [
  { flag: "-b, --bg", desc: "With start: run without the monitor" },
  { flag: "-h, --help", desc: "Show help" },
  { flag: "-v, --version", desc: "Show version" }
];

const HELP_EXAMPLES = [
  { cmd: "vyssh", desc: "Open the monitor" },
  { cmd: "vyssh start -b", desc: "Run in the background" },
  { cmd: "vyssh logs 100", desc: "Show the last 100 log lines" },
  { cmd: "vyssh stop", desc: "Stop all background servers" },
  { cmd: "vyssh uninstall", desc: "Stop the server and remove the installation" }
];

function gradient(text, from, to) {
  if (!useColor) return text;
  const chars = Array.from(text);
  const last = Math.max(chars.length - 1, 1);
  return chars
    .map((ch, i) => {
      const t = i / last;
      const r = Math.round(from[0] + (to[0] - from[0]) * t);
      const g = Math.round(from[1] + (to[1] - from[1]) * t);
      const b = Math.round(from[2] + (to[2] - from[2]) * t);
      return fg(r, g, b)(ch);
    })
    .join("");
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let altActive = false;
let monitorStop = null;

function enterScreen() {
  if (!process.stdout.isTTY || altActive) return;
  altActive = true;
  // Enter alt screen + hide cursor + enable mouse reporting so the user can
  // scroll the (non-scrollable) fullscreen canvas with the wheel. We capture
  // mouse events so terminal native scrollback doesn't fight us, and handle
  // wheel-up/wheel-down ourselves to adjust scrollOffset.
  process.stdout.write("\u001b[?1049h\u001b[?25l\u001b[?1000h\u001b[?1006h");
}

function leaveScreen() {
  if (!process.stdout.isTTY) return;
  if (altActive) {
    altActive = false;
    // Disable mouse reporting + leave alt screen + show cursor.
    process.stdout.write("\u001b[?1006l\u001b[?1000l\u001b[?1049l");
  }
  process.stdout.write("\u001b[?25h");
}

function setRawMode(on) {
  if (!process.stdin.isTTY) return;
  try {
    process.stdin.setRawMode(on);
  } catch (_) {}
}

function appPort() {
  return validatePort(readConfig().PORT) || 3000;
}

function isUsableIpv4(value) {
  if (typeof value !== "string" || !/^(\d{1,3}\.){3}\d{1,3}$/.test(value)) return false;
  const parts = value.split(".").map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  if (parts[0] === 0 || parts[0] === 127 || parts[0] === 255) return false;
  if (parts[0] === 169 && parts[1] === 254) return false;
  return true;
}

function isPrivateIpv4(value) {
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value);
}

function defaultRouteInterface() {
  try {
    const out = execFileSync("ip", ["route", "show", "default"], {
      encoding: "utf8",
      timeout: 1200
    });
    const match = out.match(/\bdev\s+(\S+)/);
    return match ? match[1] : "";
  } catch (_) {
    return "";
  }
}

function isWsl() {
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
  try {
    return /microsoft/i.test(fs.readFileSync("/proc/version", "utf8"));
  } catch (_) {
    return false;
  }
}

function parseWindowsIpconfig(output) {
  const blocks = [];
  let current = null;

  for (const raw of String(output || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/\S:\s*$/.test(line)) {
      current = { name: line.replace(/:\s*$/, "").trim(), ips: [] };
      blocks.push(current);
      continue;
    }
    if (!current || !/IPv4/i.test(line)) continue;
    const match = line.match(/\b(\d{1,3}\.){3}\d{1,3}\b/);
    if (match && isUsableIpv4(match[0])) current.ips.push(match[0]);
  }

  const usable = blocks
    .filter((block) => block.ips.length)
    .filter((block) => !/vEthernet|WSL|Docker|Virtual|Loopback|Teredo|isatap|Bluetooth/i.test(block.name))
    .map((block) => {
      let score = 0;
      if (/wi-?fi|wlan|wireless|nirkabel/i.test(block.name)) score += 30;
      else if (/ethernet|lan/i.test(block.name)) score += 20;
      return { ...block, score };
    })
    .sort((a, b) => b.score - a.score);

  return usable[0]?.ips[0] || "";
}

let windowsHostIpCache = null;

function windowsHostIpv4() {
  if (windowsHostIpCache !== null) return windowsHostIpCache;
  windowsHostIpCache = "";

  try {
    const mode = execFileSync("wslinfo", ["--networking-mode"], {
      encoding: "utf8",
      timeout: 1200
    }).trim();
    if (mode === "mirrored") return windowsHostIpCache;
  } catch (_) {
    /* ignore */
  }

  const ipconfigExecutables = [
    "/mnt/c/Windows/System32/ipconfig.exe",
    "ipconfig.exe"
  ];
  for (const exe of ipconfigExecutables) {
    try {
      const out = execFileSync(exe, [], { encoding: "utf8", timeout: 3000 });
      const ip = parseWindowsIpconfig(out);
      if (ip) {
        windowsHostIpCache = ip;
        return windowsHostIpCache;
      }
    } catch (_) {
      /* try the next command */
    }
  }

  const script = [
    "$ips = @();",
    "try { $ips = Get-NetIPConfiguration | Where-Object { $_.IPv4DefaultGateway -ne $null -and $_.NetAdapter.Status -eq 'Up' } | ForEach-Object { $_.IPv4Address.IPAddress } } catch {};",
    "if (-not $ips) { $ips = Get-CimInstance Win32_NetworkAdapterConfiguration | Where-Object { $_.IPEnabled -and $_.DefaultIPGateway } | ForEach-Object { $_.IPAddress } };",
    "$ips | Where-Object { $_ -match '^(\\d{1,3}\\.){3}\\d{1,3}$' } | Select-Object -First 1"
  ].join(" ");

  const powershellExecutables = [
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    "powershell.exe"
  ];
  for (const exe of powershellExecutables) {
    try {
      const out = execFileSync(
        exe,
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { encoding: "utf8", timeout: 6000 }
      );
      const ip = out.split(/\s+/).find(isUsableIpv4);
      if (ip) {
        windowsHostIpCache = ip;
        break;
      }
    } catch (_) {
      /* try the next executable */
    }
  }

  return windowsHostIpCache;
}

let localIpCache = "";
let localIpResolved = false;

function localIpv4() {
  if (localIpResolved) return localIpCache;
  localIpResolved = true;

  if (isWsl()) {
    const hostIp = windowsHostIpv4();
    if (hostIp) {
      localIpCache = hostIp;
      return localIpCache;
    }
  }

  const interfaces = os.networkInterfaces();
  const routeInterface = defaultRouteInterface();
  const candidates = [];

  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name] || []) {
      if (!net || net.internal || net.family !== "IPv4" || !isUsableIpv4(net.address)) continue;
      let score = 0;
      if (name === routeInterface) score -= 20;
      if (/^(eth|en|wlan|wl|wlp|enp|eno|ens|wifi|wi-fi)/i.test(name)) score -= 10;
      if (/docker|veth|br-|virbr|vmnet|vboxnet|tun|tap|wg|tailscale|zt|cni|flannel|kube|cali|dummy/i.test(name)) score += 50;
      if (isPrivateIpv4(net.address)) score -= 5;
      candidates.push({ address: net.address, score });
    }
  }

  candidates.sort((a, b) => a.score - b.score);
  localIpCache = candidates[0]?.address || "";
  return localIpCache;
}

function appUrl() {
  return `http://${localIpv4() || "127.0.0.1"}:${appPort()}`;
}

function getJson(pathname, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: "127.0.0.1", port: appPort(), path: pathname, timeout: timeoutMs },
      (res) => {
        let data = "";
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          try {
            resolve(JSON.parse(data));
          } catch (_) {
            resolve(pathname === "/health" ? { ok: false } : null);
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
    req.on("error", () => resolve(null));
  });
}

function checkServer(timeoutMs = 1500) {
  return getJson("/health", timeoutMs);
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ host: "127.0.0.1", port });
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    sock.once("connect", () => {
      sock.destroy();
      finish(false);
    });
    sock.once("error", () => finish(true));
    sock.setTimeout(800, () => {
      sock.destroy();
      finish(true);
    });
  });
}

function readPid() {
  try {
    const pid = Number.parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
    return Number.isFinite(pid) && pid > 0 ? pid : null;
  } catch (_) {
    return null;
  }
}

function removePidFile() {
  try {
    fs.unlinkSync(PID_FILE);
  } catch (_) {}
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err) && err.code === "EPERM";
  }
}

function pidStartTime() {
  try {
    const pid = readPid();
    if (pid && isAlive(pid)) return fs.statSync(PID_FILE).mtimeMs;
  } catch (_) {}
  return Date.now();
}

function logTail(lines = 14) {
  let fd = null;
  try {
    fd = fs.openSync(LOG_FILE, "r");
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 65536);
    const buf = Buffer.alloc(len);
    if (len > 0) fs.readSync(fd, buf, 0, len, size - len);
    return buf
      .toString("utf8")
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-lines)
      .join("\n");
  } catch (_) {
    return "";
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}

function truncate(text, max) {
  const s = String(text || "");
  return s.length > max ? s.slice(0, Math.max(max - 1, 0)) + "…" : s;
}

// Cut at a word boundary when possible so text is not split mid-word.
function truncateWords(text, max) {
  const s = String(text || "");
  if (s.length <= max) return s;
  if (max <= 1) return max === 1 ? "…" : "";
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp >= Math.floor(max * 0.5) ? cut.slice(0, sp) : cut) + "…";
}

function formatUptime(ms) {
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatClock() {
  return new Date().toLocaleTimeString("en-GB", { hour12: false });
}

function spinner(message) {
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  const label = String(message || "");
  const interactive = Boolean(process.stdout.isTTY);
  let frame = 0;
  let timer = null;
  let stopped = false;

  const draw = () => {
    if (stopped || !interactive) return;
    const icon = C.accent(frames[frame]);
    frame = (frame + 1) % frames.length;
    process.stdout.write(`\r${icon} ${dim(label)}`);
  };

  if (interactive) {
    draw();
    timer = setInterval(draw, 80);
  } else {
    process.stdout.write(label + "\n");
  }

  return () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearInterval(timer);
    if (interactive) process.stdout.write("\r\u001b[2K");
  };
}

function termCols() {
  return process.stdout.columns || 80;
}

function termRows() {
  return process.stdout.rows || 24;
}

function stripAnsi(s) {
  return String(s).replace(/\u001b\[[0-9;]*m/g, "");
}

function visibleLen(s) {
  return stripAnsi(s).length;
}

function padded(text, width) {
  const pad = Math.max(width - visibleLen(text), 0);
  return text + " ".repeat(pad);
}

function center(text, cols) {
  const pad = Math.max(Math.floor((cols - visibleLen(text)) / 2), 0);
  return " ".repeat(pad) + text;
}

function shouldHideLog(line) {
  const plain = stripAnsi(line).toLowerCase();
  if (!plain.trim()) return true;
  if (plain.includes("reconnect") || plain.includes("retrying")) return true;
  return false;
}

function formatBytes(bytes) {
  const b = Number(bytes) || 0;
  if (b <= 0) return "0B";
  const units = ["B", "K", "M", "G", "T"];
  const i = Math.min(Math.floor(Math.log(b) / Math.log(1024)), units.length - 1);
  const val = b / Math.pow(1024, i);
  return `${val >= 10 || i === 0 ? Math.round(val) : val.toFixed(1)}${units[i]}`;
}

function sshExec(ssh, command, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const args = [];
    if (ssh.port) args.push("-p", String(ssh.port));
    if (ssh.username) args.push("-l", ssh.username);
    if (ssh.password) {
      resolve(null);
      return;
    }
    if (ssh.privateKeyPath) args.push("-i", ssh.privateKeyPath);
    args.push("-o", "BatchMode=yes");
    args.push("-o", "ConnectTimeout=5");
    args.push("-o", "StrictHostKeyChecking=no");
    args.push("-o", "UserKnownHostsFile=/dev/null");
    args.push(ssh.host);
    args.push(command);

    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      resolve(value);
    };

    const child = execFile("ssh", args, { timeout: timeoutMs }, (err, stdout) => {
      if (err) finish(null);
      else finish(stdout);
    });

    child.on("error", () => finish(null));
  });
}

const CPU_SAMPLE_WAIT_MS = 500;

function parseCpuTicks(line) {
  const parts = String(line || "")
    .split(/\s+/)
    .map(Number);
  if (parts.length < 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const total = parts.slice(0, 7).reduce((a, b) => a + (b || 0), 0);
  const idle = (parts[3] || 0) + (parts[4] || 0);
  return { total, idle };
}

async function fetchSystemStats(ssh) {
  const cpuRead = "grep '^cpu ' /proc/stat 2>/dev/null | awk '{print $2\" \"$3\" \"$4\" \"$5\" \"$6\" \"$7\" \"$8}'; ";
  const cmd =
    "LC_ALL=C; " +
    "echo '---MEM---'; free -b 2>/dev/null | awk '/Mem:/{print $2\" \"$3\" \"$4\" \"$7}'; " +
    "echo '---DISK---'; df -B1 / 2>/dev/null | awk 'NR==2{print $2\" \"$3\" \"$4}'; " +
    "echo '---CPU---'; " +
    cpuRead +
    "sleep 0.5; " +
    cpuRead +
    "echo '---LOAD---'; cat /proc/loadavg 2>/dev/null | awk '{print $1\" \"$2\" \"$3}'; " +
    "echo '---UPTIME---'; cat /proc/uptime 2>/dev/null | awk '{print $1}'; " +
    "echo '---CPUS---'; nproc 2>/dev/null; " +
    "echo '---HOST---'; hostname 2>/dev/null; uname -sr 2>/dev/null; ";

  const out = await sshExec(ssh, cmd, 10000);
  if (!out) return null;

  const sections = {};
  let current = null;
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^---([A-Z]+)---$/);
    if (m) {
      current = m[1];
      sections[current] = [];
      continue;
    }
    if (current) sections[current].push(line);
  }

  const stats = {};
  const mem = (sections.MEM || [])[0];
  if (mem) {
    const [total, , free, avail] = mem.split(/\s+/).map(Number);
    if (total > 0) {
      const usedPct = Math.round(((total - (avail || free || 0)) / total) * 100);
      stats.mem = {
        total,
        used: total - (avail || free || 0),
        free: free || 0,
        avail: avail || free || 0,
        pct: Math.max(0, Math.min(100, usedPct))
      };
    }
  }

  const disk = (sections.DISK || [])[0];
  if (disk) {
    const [total, used, avail] = disk.split(/\s+/).map(Number);
    if (total > 0) {
      stats.disk = { total, used, avail, pct: Math.round((used / total) * 100) };
    }
  }

  const cpuLines = sections.CPU || [];
  if (cpuLines.length >= 2) {
    const a = parseCpuTicks(cpuLines[0]);
    const b = parseCpuTicks(cpuLines[1]);
    if (a && b && b.total > a.total) {
      const dt = b.total - a.total;
      const di = b.idle - a.idle;
      stats.cpuPct = Math.max(0, Math.min(100, Math.round(((dt - di) / dt) * 100)));
    }
  }

  const load = (sections.LOAD || [])[0];
  if (load) stats.load = load.split(/\s+/).slice(0, 3).map(Number);

  const up = (sections.UPTIME || [])[0];
  if (up) stats.hostUptime = Math.round(Number(up));

  const cpus = Number((sections.CPUS || [])[0]);
  if (cpus > 0) stats.cpus = cpus;
  if (stats.load && stats.cpus) stats.loadPct = Math.round((stats.load[0] / stats.cpus) * 100);

  const hostLines = sections.HOST || [];
  if (hostLines[0]) stats.hostname = hostLines[0];
  if (hostLines[1]) stats.kernel = hostLines[1];

  return stats;
}

const MAX_SAMPLES = 240;
const RENDER_INTERVAL_MS = 200;
const ANIM_EASE = 0.3;
const ANIM_SNAP = 0.6;
const SSH_FAIL_CLEAR = 3;

function createHistory() {
  return { app: [], ssh: [], cpu: [], ram: [], disk: [], load: [] };
}

function pushSample(list, level, value) {
  list.push({ t: Date.now(), level, value });
  if (list.length > MAX_SAMPLES) list.splice(0, list.length - MAX_SAMPLES);
}

function levelFor(pct, warn, bad) {
  if (pct >= bad) return 2;
  if (pct >= warn) return 1;
  return 0;
}

function clampPct(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

function animateTo(state, key, target) {
  const goal = target === null || target === undefined ? 0 : clampPct(target);
  const current = Number.isFinite(state.anim[key]) ? state.anim[key] : 0;
  const diff = goal - current;
  const next = Math.abs(diff) < ANIM_SNAP ? goal : current + diff * ANIM_EASE;
  state.anim[key] = next;
  return next;
}

function plural(n, unit) {
  return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

function formatAgo(ms) {
  const sec = Math.max(Math.floor(ms / 1000), 0);
  if (sec < 5) return "just now";
  if (sec < 60) return plural(sec, "second");
  const min = Math.floor(sec / 60);
  if (min < 60) return plural(min, "minute");
  return plural(Math.floor(min / 60), "hour");
}

function formatStamp(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function averageMs(list) {
  const vals = list
    .slice(-30)
    .filter((s) => s.level < 2 && Number.isFinite(s.value))
    .map((s) => s.value);
  if (!vals.length) return null;
  return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
}

function pill(label, kind) {
  const text = ` ● ${label} `;
  if (kind === "idle") return PILL_BG.idle(C.text(bold(text)));
  return PILL_BG[kind](C.dark(bold(text)));
}

const TICK = "▌";

function tickBar(list, width) {
  const recent = list.slice(-width);
  let out = C.empty(TICK.repeat(Math.max(width - recent.length, 0)));
  for (const s of recent) out += LEVEL_COLORS[s.level](TICK);
  return out;
}

function gaugeBar(width, gauge) {
  if (!gauge) return C.empty(TICK.repeat(width));
  const shown = clampPct(gauge.shown);
  const filled = shown > 0.5 ? Math.max(1, Math.round((shown / 100) * width)) : 0;
  const color = LEVEL_COLORS[levelFor(shown, gauge.warn, gauge.bad)];
  return color(TICK.repeat(filled)) + C.empty(TICK.repeat(width - filled));
}

function statusFromList(list, labels) {
  const last = list[list.length - 1];
  if (!last) return { label: labels.idle, kind: "idle" };
  return { label: labels[last.level], kind: LEVEL_KINDS[last.level] };
}

function buildCards(state) {
  const sys = state.system;
  const hist = state.hist;
  const ssh = state.ssh || {};
  const pctLabels = { 0: "Healthy", 1: "Warning", 2: "Critical", idle: "Waiting" };

  let sshStatus;
  if (!ssh.host) sshStatus = { label: "Not configured", kind: "idle" };
  else if (ssh.password) sshStatus = { label: "Key required", kind: "idle" };
  else sshStatus = statusFromList(hist.ssh, { 0: "Connected", 1: "Connecting", 2: "Unreachable", idle: "Waiting" });

  const appAvg = averageMs(hist.app);
  const sshAvg = averageMs(hist.ssh);
  const cpuKnown = Boolean(sys) && sys.cpuPct !== undefined;
  const loadKnown = Boolean(sys) && sys.loadPct !== undefined;
  const memKnown = Boolean(sys) && Boolean(sys.mem);
  const diskKnown = Boolean(sys) && Boolean(sys.disk);
  const loadText = sys && sys.load ? sys.load.map((n) => Number(n).toFixed(2)).join(" ") : "-";

  const cpuShown = animateTo(state, "cpu", cpuKnown ? sys.cpuPct : null);
  const ramShown = animateTo(state, "ram", memKnown ? sys.mem.pct : null);
  const diskShown = animateTo(state, "disk", diskKnown ? sys.disk.pct : null);
  const loadShown = animateTo(state, "load", loadKnown ? sys.loadPct : null);

  return [
    {
      name: "Application Server",
      target: `${localIpv4() || "127.0.0.1"}:${state.port}`,
      metric: appAvg === null ? "-" : `~${appAvg}ms`,
      status: statusFromList(hist.app, { 0: "Healthy", 1: "Starting", 2: "Unhealthy", idle: "Waiting" }),
      list: hist.app,
      isGauge: false
    },
    {
      name: "SSH Connection",
      // SSH host/user details are not shown; only a safe status is displayed.
      target: ssh.host ? "Encrypted tunnel" : "-",
      metric: sshAvg === null ? "-" : `~${sshAvg}ms`,
      status: sshStatus,
      list: hist.ssh,
      isGauge: false
    },
    {
      name: "CPU",
      target: sys && sys.cpus ? `${sys.cpus} cores` : "-",
      metric: cpuKnown ? `${sys.cpuPct}%` : "-",
      status: statusFromList(hist.cpu, pctLabels),
      list: hist.cpu,
      isGauge: true,
      gauge: { shown: cpuShown, pct: cpuKnown ? sys.cpuPct : null, warn: 65, bad: 85, label: "used" }
    },
    {
      name: "Memory",
      target: memKnown ? `${formatBytes(sys.mem.avail)} free` : "-",
      metric: memKnown ? `${formatBytes(sys.mem.used)} / ${formatBytes(sys.mem.total)}` : "-",
      status: statusFromList(hist.ram, pctLabels),
      list: hist.ram,
      isGauge: true,
      gauge: { shown: ramShown, pct: memKnown ? sys.mem.pct : null, warn: 75, bad: 90, label: "used" }
    },
    {
      name: "Disk",
      target: diskKnown ? `${formatBytes(sys.disk.avail)} free` : "-",
      metric: diskKnown ? `${formatBytes(sys.disk.used)} / ${formatBytes(sys.disk.total)}` : "-",
      status: statusFromList(hist.disk, pctLabels),
      list: hist.disk,
      isGauge: true,
      gauge: { shown: diskShown, pct: diskKnown ? sys.disk.pct : null, warn: 75, bad: 90, label: "used" }
    },
    {
      name: "System Load",
      target: "load avg",
      metric: loadText,
      status: statusFromList(hist.load, pctLabels),
      list: hist.load,
      isGauge: true,
      gauge: { shown: loadShown, pct: loadKnown ? sys.loadPct : null, warn: 70, bad: 100, label: "load" }
    }
  ];
}

function cardLines(card, w, tall) {
  const innerW = w - 2;
  const row = (content) => C.border("│") + padded(content, innerW) + C.border("│");

  const badge = pill(card.status.label, card.status.kind);
  const nameRoom = Math.max(innerW - visibleLen(badge) - 3, 4);
  const titleLeft = " " + bold(C.text(truncate(card.name, nameRoom)));
  const titleGap = Math.max(innerW - visibleLen(titleLeft) - visibleLen(badge) - 1, 1);
  const titleLine = titleLeft + " ".repeat(titleGap) + badge + " ";

  const metricCap = Math.min(Math.max(Math.floor(innerW / 2), 6), Math.max(innerW - 9, 4));
  const metric = C.gray(truncate(card.metric, metricCap));
  const targetRoom = Math.max(innerW - visibleLen(metric) - 4, 4);
  const subLeft = " " + C.gray(truncateWords(card.target, targetRoom));
  const subGap = Math.max(innerW - visibleLen(subLeft) - visibleLen(metric) - 1, 1);
  const subLine = subLeft + " ".repeat(subGap) + metric + " ";

  const barW = Math.max(innerW - 2, 4);
  const bar = card.isGauge ? gaugeBar(barW, card.gauge) : tickBar(card.list, barW);
  const barLine = " " + bar + " ";

  let leftText;
  let rightText;
  if (card.isGauge) {
    leftText = card.gauge && card.gauge.pct !== null ? `${card.gauge.pct}% ${card.gauge.label}` : "-";
    rightText = "100%";
  } else {
    const first = card.list[0];
    const last = card.list[card.list.length - 1];
    leftText = first ? formatAgo(Date.now() - first.t) : "-";
    rightText = last ? formatAgo(Date.now() - last.t) : "-";
  }
  const footHalf = Math.max(Math.floor(Math.max(innerW - 3, 8) / 2), 4);
  leftText = truncate(leftText, footHalf);
  rightText = truncate(rightText, footHalf);
  const footGap = Math.max(innerW - 2 - leftText.length - rightText.length, 1);
  const footLine = " " + C.gray(leftText) + " ".repeat(footGap) + C.gray(rightText) + " ";

  const out = [C.border("╭" + "─".repeat(innerW) + "╮"), row(titleLine), row(subLine), row(barLine)];
  if (tall) out.push(row(barLine));
  out.push(row(footLine), C.border("╰" + "─".repeat(innerW) + "╯"));
  return out;
}

function titledBox(title, contentLines, width, height) {
  const innerW = Math.max(width - 2, 1);
  const out = [];
  const titleText = " " + truncate(title, Math.max(innerW - 4, 4)) + " ";
  const fill = Math.max(innerW - 1 - visibleLen(titleText), 0);
  out.push(C.border("╭─") + bold(C.accent(titleText)) + C.border("─".repeat(fill) + "╮"));
  const bodyH = Math.max(height - 2, 0);
  for (let i = 0; i < bodyH; i++) {
    out.push(C.border("│") + padded(" " + (contentLines[i] || ""), innerW) + C.border("│"));
  }
  out.push(C.border("╰" + "─".repeat(innerW) + "╯"));
  return out;
}

function kvTable(title, rows, width) {
  const innerW = Math.max(width - 2, 16);
  const titleText = " " + title + " ";
  const labelMax = rows.reduce((m, r) => Math.max(m, r.label.length), 0);
  const lw = Math.max(labelMax + 2, titleText.length + 1);
  const vw = Math.max(innerW - lw - 1, 4);

  const out = [];
  out.push(
    C.border("╭─") +
      bold(C.accent(titleText)) +
      C.border("─".repeat(Math.max(lw - 1 - titleText.length, 0)) + "┬" + "─".repeat(vw) + "╮")
  );
  for (const r of rows) {
    const paintValue = r.paint || C.text;
    const value = paintValue(truncate(r.value, vw - 2));
    out.push(
      C.border("│") +
        padded(" " + C.muted(r.label), lw) +
        C.border("│") +
        padded(" " + value, vw) +
        C.border("│")
    );
  }
  out.push(C.border("╰" + "─".repeat(lw) + "┴" + "─".repeat(vw) + "╯"));
  return out;
}

function buildInfoTables(state, cols) {
  const sys = state.system;
  const ssh = state.ssh || {};
  // Identity details (hostname, user, host address, port) are not displayed.
  const sshHist = (state.hist && state.hist.ssh) || [];
  let sshStatusText;
  if (!ssh.host) sshStatusText = "Not configured";
  else if (sshHist.length) {
    sshStatusText = statusFromList(sshHist, { 0: "Connected", 1: "Connecting", 2: "Unreachable", idle: "Waiting" }).label;
  } else sshStatusText = ssh.password ? "Key required" : "Connecting…";

  const serverRows = [
    { label: "URL", value: state.url, paint: C.silver },
    { label: "OR", value: `localhost:${state.port}`, paint: C.silver },
    { label: "PID", value: String(state.pid || "-") },
    { label: "Uptime", value: state.uptime },
    { label: "Mode", value: "Background" }
  ];

  const sshRows = [
    { label: "Status", value: sshStatusText, paint: sshStatusText === "Connected" ? C.ok : C.light },
    { label: "Auth", value: ssh.host ? (ssh.password ? "Password" : "Key") : "-" },
    { label: "OS", value: sys ? sys.kernel || "-" : "-" },
    { label: "Uptime", value: sys && sys.hostUptime ? formatUptime(sys.hostUptime * 1000) : "-" }
  ];

  const lines = [];
  if (cols >= 90) {
    const widthA = Math.floor((cols - 3) / 2);
    const widthB = cols - 3 - widthA;
    const a = kvTable("Server", serverRows, widthA);
    const b = kvTable("SSH", sshRows, widthB);
    for (let i = 0; i < a.length; i++) lines.push(" " + a[i] + " " + b[i]);
  } else {
    const width = cols - 2;
    for (const l of kvTable("Server", serverRows, width)) lines.push(" " + l);
    for (const l of kvTable("SSH", sshRows, width)) lines.push(" " + l);
  }
  return lines;
}

function buildDetail(state, height) {
  const sys = state.system;
  const hist = state.hist;
  const tall = height - 2 >= 11;
  const last = state.lastCheck;
  const stamp = last ? formatStamp(last.t) : "-";
  const rt = last && last.ms !== null ? `${last.ms}ms` : "-";
  const out = [];

  if (tall) {
    out.push(bold(C.muted("TIMESTAMP")));
    out.push(C.text(stamp));
    out.push(bold(C.muted("RESPONSE TIME")));
    out.push(C.text(rt));
  } else {
    out.push(C.muted("TIMESTAMP  ") + C.text(stamp));
    out.push(C.muted("RESPONSE   ") + C.text(rt));
  }
  out.push(bold(C.muted("CONDITIONS")));

  const sshLast = hist.ssh[hist.ssh.length - 1];
  const cpuOk = sys && sys.cpuPct !== undefined;
  const loadOk = sys && sys.loadPct !== undefined;
  const conds = [
    { text: "Server responds on /health", ok: state.everChecked ? state.healthOk : null, extra: "" },
    { text: "SSH connected", ok: sshLast ? (sshLast.level === 0 ? true : sshLast.level === 2 ? false : null) : null, extra: "" },
    { text: "CPU below 85%", ok: cpuOk ? sys.cpuPct < 85 : null, extra: cpuOk ? `${sys.cpuPct}%` : "" },
    { text: "Memory below 90%", ok: sys && sys.mem ? sys.mem.pct < 90 : null, extra: sys && sys.mem ? `${sys.mem.pct}%` : "" },
    { text: "Disk below 90%", ok: sys && sys.disk ? sys.disk.pct < 90 : null, extra: sys && sys.disk ? `${sys.disk.pct}%` : "" },
    { text: "Load below 100%", ok: loadOk ? sys.loadPct < 100 : null, extra: loadOk ? `${sys.loadPct}%` : "" }
  ];

  for (const c of conds) {
    const mark = c.ok === null ? C.muted("○") : c.ok ? C.ok("✓") : C.red("✗");
    out.push(mark + " " + C.text(c.text) + (c.extra ? dim("  " + c.extra) : ""));
  }
  return out;
}

function buildLogContent(state, width, height) {
  const innerW = Math.max(width - 3, 10);
  const colLevelW = 5;
  // Keep 1 space on the right so messages do not touch the frame line.
  const msgW = Math.max(innerW - colLevelW - 4, 4);
  const content = [];
  content.push(
    bold(C.muted("LEVEL".padEnd(colLevelW))) + " " + C.border("│") + " " + bold(C.muted(truncate("MESSAGE", msgW)))
  );
  content.push(C.border("─".repeat(colLevelW + 1) + "┼" + "─".repeat(Math.max(innerW - colLevelW - 3, 1))));

  const logRows = Math.max(height - 4, 1);
  const recent = state.logs.slice(-logRows);
  for (let i = 0; i < logRows; i++) {
    const entry = recent[i];
    if (!entry) {
      content.push(i === 0 && recent.length === 0 ? dim("Waiting for logs…") : "");
      continue;
    }
    const level = entry.err ? C.red("ERROR".padEnd(colLevelW)) : C.accent("INFO".padEnd(colLevelW));
    content.push(level + " " + C.border("│") + " " + C.text(truncate(entry.text, msgW)));
  }
  return content;
}

function overallStatus(cards) {
  const active = cards.filter((c) => c.status.kind !== "idle");
  const okCount = active.filter((c) => c.status.kind === "ok").length;
  const hasBad = active.some((c) => c.status.kind === "bad");
  const hasWarn = active.some((c) => c.status.kind === "warn");
  const kind = hasBad ? "bad" : hasWarn ? "warn" : active.length > 0 ? "ok" : "idle";
  const label = active.length ? `${okCount}/${active.length} Healthy` : "Waiting";
  return { kind, label };
}

function buildHeader(state, cols, level, cards) {
  const lines = [];
  const overall = overallStatus(cards);

  if (level >= 1) {
    for (const line of logoLines()) lines.push(center(line, cols));
  }

  if (level >= 2) {
    lines.push("");
    lines.push(
      center(
        bold(C.accent("Vyssh")) + C.text(" · SSH Dashboard & Management Console ") + C.muted(`v${pkg.version}`),
        cols
      )
    );
    lines.push("");
    lines.push(center(C.text("The server keeps running in the background when the monitor is closed."), cols));
    lines.push(center(C.text("Press ") + C.accent("Ctrl+C") + C.text(" to close the monitor."), cols));
    lines.push(center(C.text("Run ") + C.accent("vyssh stop") + C.text(" to stop the server."), cols));
    lines.push("");
  } else if (level === 1) {
    lines.push(center(dim("SSH Dashboard & Management Console ") + C.muted(`v${pkg.version}`), cols));
    lines.push("");
  }

  let headLeft =
    " " + bold(gradient("VYSSH", GRADIENT_START, GRADIENT_END)) + dim("  Monitor") + (level === 0 ? C.muted(` v${pkg.version}`) : "");
  let headRight = pill(overall.label, overall.kind) + " " + C.muted(formatClock()) + " ";
  // Narrow terminal: drop elements one by one so the line never exceeds the screen width.
  if (visibleLen(headLeft) + visibleLen(headRight) + 1 > cols) {
    headLeft = " " + bold(gradient("VYSSH", GRADIENT_START, GRADIENT_END));
  }
  if (visibleLen(headLeft) + visibleLen(headRight) + 1 > cols) {
    headRight = pill(overall.label, overall.kind) + " ";
  }
  lines.push(headLeft + " ".repeat(Math.max(cols - visibleLen(headLeft) - visibleLen(headRight), 1)) + headRight);

  for (const l of buildInfoTables(state, cols)) lines.push(l);

  if (level >= 1) lines.push("");
  return lines;
}

const LAYOUT_PLANS = [
  { level: 2, tall: true, minCols: 72 },
  { level: 1, tall: true, minCols: 66 },
  { level: 1, tall: false, minCols: 66 },
  { level: 0, tall: false, minCols: 0 }
];

// Card list for scrolling in the monitor. On short terminals we no longer
// truncate silently — instead the user scrolls with arrow keys / mouse.
let scrollOffset = 0;

function renderServerMonitor(state) {
  const cols = Math.max(termCols(), 40);
  const rows = Math.max(termRows(), 16);
  const cards = buildCards(state);

  const perRow = cols >= 114 ? 3 : cols >= 72 ? 2 : 1;
  const cardW = Math.max(Math.floor((cols - 2 - (perRow - 1)) / perRow), 20);

  // Pick the largest layout plan that fits the header + at least one card
  // row. Previously, on short terminals we truncated content; now we still
  // render everything and let the user scroll.
  let plan = LAYOUT_PLANS[LAYOUT_PLANS.length - 1];
  let header = buildHeader(state, cols, plan.level, cards);
  for (const p of LAYOUT_PLANS) {
    if (cols < p.minCols) continue;
    const h = buildHeader(state, cols, p.level, cards);
    const cardH = p.tall ? 7 : 6;
    if (h.length + cardH + 1 + 7 <= rows) {
      plan = p;
      header = h;
      break;
    }
  }

  const cardH = plan.tall ? 7 : 6;
  const headerLines = header.slice();
  const fullCards = cards.map((c) => cardLines(c, cardW, plan.tall));

  // Compose the full un-truncated content (header + all cards + trailing
  // detail/log region sized to the available space). We then window it with
  // scrollOffset so nothing is clipped — the user scrolls to see it all.
  const body = [];

  // We always render all cards (not just the ones that fit).
  for (let r = 0; r < fullCards.length; r += perRow) {
    const group = fullCards.slice(r, r + perRow);
    for (let i = 0; i < (group[0] ? group[0].length : 0); i++) {
      body.push(" " + group.map((g) => g[i]).join(" "));
    }
  }

  // Trailing "LATEST CHECK" + "SERVER LOG" region.
  const usedBeforeTrailing = headerLines.length + body.length + 1;
  const trailingH = Math.max(rows - usedBeforeTrailing - scrollOffset, 7);
  if (trailingH >= 7) {
    const regionW = cols - 2;
    if (cols >= 96) {
      const detailW = 46;
      const logW = regionW - detailW - 1;
      const detailBox = titledBox("LATEST CHECK", buildDetail(state, trailingH), detailW, trailingH);
      const logBox = titledBox("SERVER LOG", buildLogContent(state, logW, trailingH), logW, trailingH);
      for (let i = 0; i < trailingH; i++) body.push(" " + (detailBox[i] || "") + " " + (logBox[i] || ""));
    } else {
      const logBox = titledBox("SERVER LOG", buildLogContent(state, regionW, trailingH), regionW, trailingH);
      for (const l of logBox) body.push(" " + l);
    }
  }

  const fullLines = [...headerLines, ...body];

  // Scrolling window over the full content.
  const viewportRows = Math.max(rows - 1, 1); // reserve last line for footer
  const maxOffset = Math.max(fullLines.length - viewportRows, 0);
  if (scrollOffset > maxOffset) scrollOffset = maxOffset;
  if (scrollOffset < 0) scrollOffset = 0;

  const windowed = fullLines.slice(scrollOffset, scrollOffset + viewportRows);

  // Pad so the footer sits at the bottom and clearing works.
  while (windowed.length < viewportRows) windowed.push("");

  const scrollHint = maxOffset > 0
    ? dim(`  ·  ↑↓/PgUp/PgDn/🖱 scroll (${scrollOffset}/${maxOffset})`)
    : "";
  const footerParts = [
    C.accent("Ctrl+C") + dim(" Close monitor"),
    dim("Server keeps running"),
    dim("Refresh: server 2s, SSH 5s")
  ];
  let footer = "";
  for (const p of footerParts) {
    const next = footer ? footer + C.muted("  ·  ") + p : p;
    if (visibleLen(next) + visibleLen(scrollHint) > cols - 2) break;
    footer = next;
  }
  footer = footer + scrollHint;

  windowed.push(" " + footer);

  const frame = windowed
    .slice(0, rows)
    .map((l) => l + "\u001b[K")
    .join("\n");
  process.stdout.write("\u001b[H" + frame + "\u001b[J");
}

const WAITING_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
let waitingFrame = 0;

function renderWaitingScreen() {
  const cols = Math.max(termCols(), 20);
  const rows = Math.max(termRows(), 5);
  const lines = [];
  const top = Math.max(Math.floor((rows - 6) / 2), 0);
  for (let i = 0; i < top; i++) lines.push("");

  const spin = WAITING_FRAMES[waitingFrame % WAITING_FRAMES.length];
  const dots = ".".repeat(waitingFrame % 4);
  waitingFrame += 1;

  const localUrl = appUrl();

  lines.push(center(C.accent(spin) + " " + bold(C.text("waiting ssh")) + C.muted(dots), cols));
  lines.push("");
  const ipLine = C.muted("IP   ".padEnd(6)) + C.silver(localUrl);
  const aliasLine = C.muted("OR".padEnd(6)) + C.silver(`localhost:${appPort()}`);
  const blockW = Math.max(visibleLen(ipLine), visibleLen(aliasLine));
  const blockLeft = Math.max(Math.floor((cols - blockW) / 2), 0);

  lines.push(" ".repeat(blockLeft) + ipLine);
  lines.push(" ".repeat(blockLeft) + aliasLine);

  const frame = lines.map((line) => line + "\u001b[K").join("\n");
  process.stdout.write("\u001b[H" + frame + "\u001b[J");
}

function leadFor(width) {
  return " ".repeat(Math.max(Math.floor((termCols() - width) / 2), 0));
}

function panelBox(title, contentLines, width, accent) {
  const paintTitle = accent || C.text;
  const innerW = width - 2;
  const out = [];
  if (title) {
    const titleText = ` ${truncate(title, Math.max(innerW - 4, 4))} `;
    const fill = Math.max(innerW - 1 - visibleLen(titleText), 0);
    out.push(C.border("╭─") + bold(paintTitle(titleText)) + C.border("─".repeat(fill) + "╮"));
  } else {
    out.push(C.border("╭" + "─".repeat(innerW) + "╮"));
  }
  for (const line of contentLines) {
    if (line === "---") {
      out.push(C.border("├" + "─".repeat(innerW) + "┤"));
    } else {
      out.push(C.border("│") + padded(" " + line, innerW) + C.border("│"));
    }
  }
  out.push(C.border("╰" + "─".repeat(innerW) + "╯"));
  return out;
}

function printBox(title, contentLines, width, accent) {
  const lead = leadFor(width);
  const box = panelBox(title, contentLines, width, accent);
  process.stdout.write(box.map((l) => lead + l).join("\n") + "\n");
}

function printCard(title, color, items, footer) {
  const W = Math.min(Math.max(termCols() - 4, 48), 64);
  const innerW = W - 2;
  const contentLines = [];
  for (const item of items) {
    const label = C.muted(item.label.padEnd(10));
    const valPainter = item.painter || C.text;
    const val = valPainter(truncate(item.value, innerW - 13));
    contentLines.push(`${label} ${val}`);
  }
  if (footer) {
    contentLines.push("---");
    contentLines.push(dim(truncate(footer, innerW - 3)));
  }
  process.stdout.write("\n");
  printBox(title, contentLines, W, color);
  process.stdout.write("\n");
}

function printBanner() {
  const cols = termCols();
  const out = [""];
  if (cols >= LOGO_WIDTH + 3) {
    for (const line of logoLines()) out.push(center(line, cols));
  } else {
    out.push(center(gradient("V Y S S H", GRADIENT_START, GRADIENT_END), cols));
  }
  out.push("");
  out.push(center(C.text("SSH Dashboard & Management Console"), cols));
  out.push(center(C.muted(`v${pkg.version}`), cols));
  out.push("");
  process.stdout.write(out.join("\n") + "\n");
}

function printHelp() {
  const cols = termCols();
  const W = Math.min(Math.max(cols - 4, 56), 84);
  const showAlias = W >= 68;
  const lines = [];

  lines.push(bold(C.accent("Usage")));
  lines.push(C.text("vyssh") + " " + C.muted("[command] [options]"));
  lines.push("---");

  lines.push(bold(C.accent("Commands")));
  if (showAlias) {
    lines.push(C.muted("COMMAND".padEnd(16)) + " " + C.muted("ALIAS".padEnd(10)) + " " + C.muted("DESCRIPTION"));
  }
  for (const row of HELP_ROWS) {
    if (showAlias) {
      lines.push(
        C.light(row.usage.padEnd(16)) + " " + C.gray(row.alias.padEnd(10)) + " " + dim(truncate(row.desc, W - 31))
      );
    } else {
      lines.push(C.light(row.usage.padEnd(16)) + " " + dim(truncate(row.desc, W - 20)));
    }
  }
  lines.push("---");

  lines.push(bold(C.accent("Options")));
  for (const opt of HELP_OPTIONS) {
    lines.push(C.light(opt.flag.padEnd(16)) + " " + dim(truncate(opt.desc, W - 20)));
  }
  lines.push("---");

  lines.push(bold(C.accent("Examples")));
  for (const ex of HELP_EXAMPLES) {
    lines.push(C.muted("$ ") + C.text(ex.cmd.padEnd(16)) + " " + dim(truncate(ex.desc, W - 23)));
  }
  lines.push("---");

  lines.push(bold(C.accent("Info")));
  lines.push(C.muted("URL".padEnd(10)) + C.silver(appUrl()));
  lines.push(C.muted("Log file".padEnd(10)) + C.text(truncate(path.basename(LOG_FILE), W - 16)));
  lines.push(C.muted("PID file".padEnd(10)) + C.text(truncate(path.basename(PID_FILE), W - 16)));
  lines.push(C.muted("Version".padEnd(10)) + C.text(`v${pkg.version}`));

  printBanner();
  printBox("Help", lines, W, C.accent);
  process.stdout.write("\n");
}

async function terminate(pid) {
  try {
    process.kill(pid, "SIGTERM");
  } catch (err) {
    if (!err || err.code !== "ESRCH") throw err;
  }
  for (let i = 0; i < 25; i++) {
    if (!isAlive(pid)) break;
    await sleep(200);
  }
  if (isAlive(pid)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (_) {}
    await sleep(300);
  }
}

// Collect all background server processes: PID in app.pid + any other process
// still running src/server.js (e.g. from a previous start -b).
function isThisProjectProcess(pid) {
  try {
    if (process.platform !== "win32") {
      const cwd = fs.realpathSync(`/proc/${pid}/cwd`);
      return cwd === ROOT;
    }
  } catch (_) {}
  return true;
}

function findServerPids() {
  const pids = new Set();
  const savedPid = readPid();
  if (savedPid && isAlive(savedPid)) pids.add(Number(savedPid));

  if (process.platform === "win32") {
    try {
      const out = execFileSync("powershell", [
        "-NoProfile", "-Command",
        "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*src\\server.js*' -and $_.Name -match '^node' } | Select-Object -ExpandProperty ProcessId"
      ], { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] });
      out.split(/\r?\n/).forEach((row) => {
        const pid = Number.parseInt(row.trim(), 10);
        if (Number.isFinite(pid) && pid > 0 && pid !== process.pid && isThisProjectProcess(pid)) pids.add(pid);
      });
    } catch (_) {}
  } else {
    try {
      const out = execFileSync("ps", ["-eo", "pid=,comm=,args="], {
        encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"]
      });
      for (const row of out.split(/\r?\n/)) {
        const m = row.trim().match(/^(\d+)\s+(\S+)\s+(.*)$/);
        if (!m) continue;
        const pid = Number(m[1]);
        const comm = m[2];
        const args = m[3];
        if (pid === process.pid) continue;
        // Must be an actual node process (not a shell that merely mentions the file name).
        if (!/^(?:\S*\/)?node(?:js)?(?:\s|$)/i.test(args)) continue;
        // Skip `node -e "..."` that happens to mention src/server.js.
        if (/(?:^|\s)(?:-e|--eval)(?:\s|$)/.test(args)) continue;
        if (!/(?:^|\s)[^\s]*src[\\/]server\.js(?:\s|$)/.test(args)) continue;
        if (!isThisProjectProcess(pid)) continue;
        pids.add(pid);
      }
    } catch (_) {}
  }
  return [...pids];
}

async function stopAllServers() {
  const pids = findServerPids();
  for (const pid of pids) {
    try {
      await terminate(pid);
    } catch (_) {}
  }
  const remaining = pids.filter((pid) => isAlive(pid));
  removePidFile();
  return { pids, remaining };
}

function spawnDetached() {
  const fd = fs.openSync(LOG_FILE, "a");
  let child = null;
  try {
    child = spawn(process.execPath, [SERVER_ENTRY], {
      cwd: ROOT,
      detached: true,
      stdio: ["ignore", fd, fd],
      env: process.env
    });
    child.on("error", () => {});
    child.unref();
  } finally {
    try {
      fs.closeSync(fd);
    } catch (_) {}
  }
  if (!child || !child.pid) throw new Error("Could not create the server process");
  fs.writeFileSync(PID_FILE, String(child.pid) + "\n");
  return child;
}

const SSH_PLACEHOLDER_USERS = new Set(["your_token", "token_anda", "your_username", "username"]);

function isSshConfigured(ssh) {
  if (!ssh || !ssh.host) return false;
  const username = String(ssh.username || "").trim();
  if (!username) return false;
  return !SSH_PLACEHOLDER_USERS.has(username.toLowerCase());
}

function runMonitor(startTime) {
  return new Promise((resolve) => {
    let ssh = null;
    try {
      ssh = buildSshConfig(readConfig());
    } catch (_) {
      ssh = null;
    }

    const state = {
      url: appUrl(),
      port: appPort(),
      pid: readPid(),
      uptime: "0s",
      healthOk: false,
      everHealthy: false,
      everChecked: false,
      lastCheck: null,
      sshEver: false,
      sshFails: 0,
      hist: createHistory(),
      logs: [],
      system: null,
      anim: {},
      ssh
    };

    let healthTimer = null;
    let renderTimer = null;
    let statsTimer = null;
    let logTimer = null;
    let configTimer = null;
    let stopped = false;

    const doRender = () => {
      if (stopped) return;
      state.uptime = formatUptime(Date.now() - startTime);
      state.pid = readPid() || state.pid;
      if (isSshConfigured(state.ssh)) renderServerMonitor(state);
      else renderWaitingScreen();
    };

    const onKeypress = (str, key) => {
      if (!key || stopped) return;
      if (key.ctrl && key.name === "c") return closeMonitor();

      const seq = typeof str === "string" ? str : "";
      const viewportRows = Math.max(termRows() - 1, 1);
      const name = key.name;
      let handled = true;

      // SGR mouse mode (\u001b[?1006h) wheel events arrive as:
      //   wheel up   = \u001b[<64;<col>;<row>M
      //   wheel down = \u001b[<65;<col>;<row>M
      const wheelMatch = seq.match(/\u001b\[<(64|65);\d+;\d+M/);
      if (wheelMatch) {
        if (wheelMatch[1] === "64") scrollOffset -= 3; // wheel up
        else scrollOffset += 3; // wheel down
        if (scrollOffset < 0) scrollOffset = 0;
        if (isSshConfigured(state.ssh)) renderServerMonitor(state);
        else renderWaitingScreen();
        return;
      }

      // Ignore other mouse press/release sequences (don't type them).
      if (seq.startsWith("\u001b[<") || seq.startsWith("\u001b[M")) return;

      switch (name) {
        case "up":
          scrollOffset -= 1;
          break;
        case "down":
          scrollOffset += 1;
          break;
        case "pageup":
          scrollOffset -= viewportRows;
          break;
        case "pagedown":
          scrollOffset += viewportRows;
          break;
        case "home":
          scrollOffset = 0;
          break;
        case "end":
          scrollOffset = Number.MAX_SAFE_INTEGER;
          break;
        case "space":
          scrollOffset += viewportRows;
          break;
        default:
          handled = false;
      }
      // Also support plain j/k and Ctrl+B/Ctrl+F as vim-style scrolling.
      if (!handled) {
        if (seq === "k") { scrollOffset -= 1; handled = true; }
        else if (seq === "j") { scrollOffset += 1; handled = true; }
        else if (key.ctrl && name === "b") { scrollOffset -= viewportRows; handled = true; }
        else if (key.ctrl && name === "f") { scrollOffset += viewportRows; handled = true; }
      }
      if (handled) {
        if (scrollOffset < 0) scrollOffset = 0;
        if (isSshConfigured(state.ssh)) renderServerMonitor(state);
        else renderWaitingScreen();
      }
    };

    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      if (healthTimer) clearInterval(healthTimer);
      if (renderTimer) clearInterval(renderTimer);
      if (statsTimer) clearInterval(statsTimer);
      if (logTimer) clearInterval(logTimer);
      if (configTimer) clearInterval(configTimer);
      process.stdout.removeListener("resize", doRender);
      if (process.stdin.isTTY) {
        process.stdin.removeListener("keypress", onKeypress);
        setRawMode(false);
        process.stdin.pause();
      }
      monitorStop = null;
      leaveScreen();
    };

    function closeMonitor() {
      if (stopped) return;
      const pid = readPid();
      const running = isAlive(pid);
      const uptime = formatUptime(Date.now() - startTime);
      cleanup();
      printCard(
        "Monitor closed",
        C.accent,
        [
          { label: "Server", value: running ? "Still running in the background" : "Not running", painter: running ? C.accent : C.red },
          { label: "PID", value: running ? String(pid) : "-" },
          { label: "Uptime", value: uptime }
        ],
        "Stop the server with: vyssh stop"
      );
      resolve(true);
    }

    monitorStop = closeMonitor;

    const refreshStats = async () => {
      if (stopped || !isSshConfigured(state.ssh)) return;
      const t0 = Date.now();
      const stats = await fetchSystemStats(state.ssh);
      const ms = Math.max(Date.now() - t0 - CPU_SAMPLE_WAIT_MS, 1);
      if (stopped) return;
      if (!stats) {
        state.sshFails += 1;
        pushSample(state.hist.ssh, state.sshEver || state.sshFails >= SSH_FAIL_CLEAR ? 2 : 1, null);
        if (state.sshFails >= SSH_FAIL_CLEAR) state.system = null;
        return;
      }
      state.sshEver = true;
      state.sshFails = 0;
      state.system = stats;
      const h = state.hist;
      pushSample(h.ssh, 0, ms);
      if (stats.cpuPct !== undefined) pushSample(h.cpu, levelFor(stats.cpuPct, 65, 85), stats.cpuPct);
      if (stats.mem) pushSample(h.ram, levelFor(stats.mem.pct, 75, 90), stats.mem.pct);
      if (stats.disk) pushSample(h.disk, levelFor(stats.disk.pct, 75, 90), stats.disk.pct);
      if (stats.loadPct !== undefined) pushSample(h.load, levelFor(stats.loadPct, 70, 100), stats.loadPct);
    };

    const refreshSshConfig = () => {
      try {
        state.ssh = buildSshConfig(readConfig());
      } catch (_) {
        state.ssh = null;
      }
    };

    const watchSshConfig = () => {
      if (stopped) return;
      const wasConfigured = isSshConfigured(state.ssh);
      refreshSshConfig();
      const nowConfigured = isSshConfigured(state.ssh);
      if (nowConfigured && !wasConfigured) {
        state.sshEver = false;
        state.sshFails = 0;
        state.system = null;
        refreshStats();
      }
    };

    const checkHealth = async () => {
      if (stopped) return;
      const t0 = Date.now();
      const h = await checkServer(1200);
      const ms = Date.now() - t0;
      if (stopped) return;
      const ok = Boolean(h && h.ok);
      state.healthOk = ok;
      state.everChecked = true;
      if (ok) state.everHealthy = true;
      pushSample(state.hist.app, ok ? 0 : state.everHealthy ? 2 : 1, ok ? ms : null);
      state.lastCheck = { t: Date.now(), ms: ok ? ms : null };
    };

    const refreshLogs = () => {
      if (stopped) return;
      state.logs = logTail(200)
        .split("\n")
        .filter((l) => !shouldHideLog(l))
        .map((l) => {
          const clean = stripAnsi(l).replace(/\t/g, " ").trim();
          return { err: /error|fail|fatal|exception/i.test(clean), text: clean };
        });
    };

    enterScreen();
    readline.emitKeypressEvents(process.stdin);
    setRawMode(true);
    process.stdin.resume();
    process.stdin.on("keypress", onKeypress);
    process.stdout.on("resize", doRender);

    refreshLogs();
    doRender();
    renderTimer = setInterval(doRender, RENDER_INTERVAL_MS);

    checkHealth();
    healthTimer = setInterval(checkHealth, 2000);

    refreshStats();
    statsTimer = setInterval(refreshStats, 5000);

    configTimer = setInterval(watchSshConfig, 1000);

    logTimer = setInterval(refreshLogs, 1000);
  });
}

async function actionStart() {
  const port = appPort();
  const health = await checkServer();
  const running = Boolean(health);

  if (!running && !(await isPortFree(port))) {
    printCard("Port already in use", C.red, [
      { label: "Port", value: String(port) },
      { label: "Hint", value: "Change PORT or stop the other process" }
    ]);
    return false;
  }

  const interactive = Boolean(process.stdout.isTTY) && Boolean(process.stdin.isTTY);

  if (!interactive) {
    if (running) {
      printCard("Server already running", C.accent, [
        { label: "URL", value: appUrl(), painter: C.silver },
        { label: "PID", value: String(readPid() || "-") },
        { label: "Status", value: "Active", painter: C.accent }
      ]);
      return true;
    }
    return await actionStartBackground();
  }

  let startTime = Date.now();
  if (running) {
    startTime = pidStartTime();
  } else {
    try {
      spawnDetached();
    } catch (err) {
      printCard("Failed to start server", C.red, [{ label: "Cause", value: err.message, painter: C.red }]);
      return false;
    }
  }

  return await runMonitor(startTime);
}

async function actionStartBackground() {
  const port = appPort();
  const health = await checkServer();
  if (health) {
    printCard("Server already running", C.yellow, [
      { label: "URL", value: appUrl(), painter: C.silver },
      { label: "PID", value: String(readPid() || "-") }
    ]);
    return false;
  }

  if (!(await isPortFree(port))) {
    printCard("Port already in use", C.red, [
      { label: "Port", value: String(port) },
      { label: "Hint", value: "Change PORT or stop the other process" }
    ]);
    return false;
  }

  const stop = spinner("Starting server in the background…");
  let child = null;
  try {
    child = spawnDetached();
  } catch (err) {
    stop();
    printCard("Failed to start server", C.red, [{ label: "Cause", value: err.message, painter: C.red }]);
    return false;
  }

  let healthy = null;
  for (let i = 0; i < 25; i++) {
    await sleep(400);
    healthy = await checkServer(1200);
    if (healthy || !isAlive(child.pid)) break;
  }
  stop();

  if (!healthy) {
    const alive = isAlive(child.pid);
    if (!alive) removePidFile();
    printCard(
      "Failed to start server",
      C.red,
      [
        { label: "Cause", value: alive ? "Server is not responding on /health" : "Process exited unexpectedly", painter: C.red },
        { label: "PID", value: alive ? String(child.pid) : "-" },
        { label: "Log file", value: path.basename(LOG_FILE) }
      ],
      "Run vyssh logs for details."
    );
    return false;
  }

  printCard("Server running in the background", C.accent, [
    { label: "URL", value: appUrl(), painter: C.silver },
    { label: "PID", value: String(child.pid), painter: C.yellow },
    { label: "Status", value: "Active", painter: C.accent }
  ]);
  return true;
}

async function stopServerForUninstall() {
  const pids = findServerPids();
  if (pids.length) {
    const stop = spinner(`Stopping ${pids.length} server process${pids.length > 1 ? "es" : ""}…`);
    const { remaining } = await stopAllServers();
    stop();
    if (remaining.length) {
      return { ok: false, remaining };
    }
  } else {
    removePidFile();
  }
  return { ok: true, pids };
}

async function actionUninstall() {
  const stopResult = await stopServerForUninstall();
  if (!stopResult.ok) {
    printCard("Failed to stop server", C.red, [
      { label: "PID", value: stopResult.remaining.join(", "), painter: C.red },
      { label: "Cause", value: "Process could not be stopped. Run 'vyssh stop' first.", painter: C.red }
    ]);
    return false;
  }

  const dataDir = runtime.DATA_DIR;
  const items = [
    { label: "Server", value: stopResult.pids ? "Stopped" : "Not running", painter: C.accent },
    { label: "PID file", value: "Removed" }
  ];

  // Remove the persistent data directory (~/.vyssh-data: config.json, app.log, app.pid).
  let dataRemoved = false;
  try {
    if (fs.existsSync(dataDir)) {
      fs.rmSync(dataDir, { recursive: true, force: true });
      dataRemoved = true;
    }
  } catch (err) {
    printCard("Warning: could not remove data directory", C.yellow, [
      { label: "Path", value: dataDir, painter: C.yellow },
      { label: "Error", value: err.message, painter: C.red }
    ]);
  }
  if (dataRemoved) {
    items.push({ label: "Data dir", value: dataDir, painter: C.accent });
  }

  // For a GitHub (install.sh) install, also remove the installation directory
  // and the CLI wrapper it registered. For an npm install, the package is
  // removed with `npm uninstall -g vyssh` instead. A global npm install
  // places the package under a `node_modules` directory, which a standalone
  // project checkout / GitHub install never does.
  const npmInstall = path.basename(path.dirname(ROOT)) === "node_modules";

  if (!npmInstall) {
    const binCandidates = ["/usr/local/bin/vyssh", path.join(os.homedir(), ".local/bin", "vyssh")];
    const removedPaths = [];
    for (const binPath of binCandidates) {
      try {
        if (fs.existsSync(binPath)) {
          const content = fs.readFileSync(binPath, "utf8");
          // Only remove wrappers that actually point at this installation.
          if (content.includes(ROOT)) {
            fs.unlinkSync(binPath);
            removedPaths.push(binPath);
          }
        }
      } catch (_) {}
    }
    if (removedPaths.length) {
      items.push({ label: "CLI command", value: removedPaths.join(", "), painter: C.accent });
    }

    const rcFiles = [path.join(os.homedir(), ".bashrc"), path.join(os.homedir(), ".zshrc")];
    const rcCleaned = [];
    for (const rcFile of rcFiles) {
      try {
        if (!fs.existsSync(rcFile)) continue;
        const content = fs.readFileSync(rcFile, "utf8");
        const lines = content.split("\n");
        const filtered = lines.filter((line) => {
          if (line.trim().startsWith("# Added by vyssh installer")) return false;
          if (/export PATH=.*\.local\/bin/.test(line)) return false;
          return true;
        });
        if (filtered.length !== lines.length) {
          fs.writeFileSync(rcFile, filtered.join("\n"));
          rcCleaned.push(rcFile);
        }
      } catch (_) {}
    }
    if (rcCleaned.length) {
      items.push({ label: "Shell config", value: "PATH entry cleaned", painter: C.accent });
    }

    let dirRemoved = false;
    // Never delete a git working tree (e.g. a developer's checkout).
    if (fs.existsSync(path.join(ROOT, ".git"))) {
      items.push({
        label: "Install dir",
        value: "Skipped (git checkout): " + ROOT,
        painter: C.yellow
      });
    } else {
      try {
        fs.rmSync(ROOT, { recursive: true, force: true });
        dirRemoved = true;
      } catch (err) {
        printCard("Warning: could not remove installation directory", C.yellow, [
          { label: "Path", value: ROOT, painter: C.yellow },
          { label: "Error", value: err.message, painter: C.red }
        ]);
      }
      if (dirRemoved) {
        items.push({ label: "Install dir", value: ROOT, painter: C.accent });
      }
    }
  } else {
    items.push({ label: "Package", value: "Remove with: npm uninstall -g vyssh", painter: C.muted });
  }

  printCard("VySSH uninstalled", C.accent, items,
    "If vyssh is still on your PATH, open a new terminal or run 'source ~/.bashrc'."
  );
  return dataRemoved || items.length > 2;
}

async function actionStop() {
  const pids = findServerPids();
  if (!pids.length) {
    removePidFile();
    printCard("Server not running", C.yellow, [{ label: "Status", value: "There is no process to stop" }]);
    return false;
  }

  const stop = spinner(`Stopping ${pids.length} server process${pids.length > 1 ? "es" : ""}…`);
  const { remaining } = await stopAllServers();
  stop();

  if (remaining.length) {
    printCard("Failed to stop server", C.red, [
      { label: "PID", value: remaining.join(", "), painter: C.red },
      { label: "Cause", value: "Process could not be stopped", painter: C.red }
    ]);
    return false;
  }

  printCard("Server stopped", C.accent, [
    { label: "PID", value: pids.join(", ") },
    { label: "Processes", value: String(pids.length) }
  ]);
  return true;
}

async function actionRestart() {
  const pids = findServerPids();
  if (pids.length) {
    const stop = spinner(`Stopping ${pids.length} server process${pids.length > 1 ? "es" : ""}…`);
    const { remaining } = await stopAllServers();
    stop();
    if (remaining.length) {
      printCard("Failed to stop server", C.red, [
        { label: "PID", value: remaining.join(", "), painter: C.red },
        { label: "Cause", value: "Process could not be stopped", painter: C.red }
      ]);
      return false;
    }
    await sleep(300);
  }
  removePidFile();
  return await actionStartBackground();
}

async function actionStatus() {
  const pid = readPid();
  const alive = isAlive(pid);
  const health = await checkServer();
  const healthy = Boolean(health && health.ok);

  let label = "Not running";
  let painter = C.red;
  let title = "Server not running";
  let color = C.red;
  if (healthy) {
    label = "Active";
    painter = C.accent;
    title = "Server active";
    color = C.accent;
  } else if (health) {
    label = "Responding but unhealthy";
    painter = C.yellow;
    title = "Server unhealthy";
    color = C.yellow;
  }

  printCard(title, color, [
    { label: "Status", value: label, painter },
    { label: "URL", value: appUrl(), painter: C.silver },
    { label: "Port", value: String(appPort()) },
    { label: "PID", value: alive ? String(pid) : "-", painter: alive ? C.yellow : C.text },
    { label: "Log file", value: path.basename(LOG_FILE) }
  ]);
  return healthy;
}

async function actionLogs(count) {
  const n = Math.max(1, Math.min(500, Number.isFinite(count) ? count : 30));
  const text = logTail(n);
  if (!text) {
    printCard("No logs yet", C.yellow, [{ label: "Log file", value: path.basename(LOG_FILE) }]);
    return true;
  }
  const rows = text.split("\n");
  const width = Math.max(termCols() - 4, 20);
  process.stdout.write(
    "\n" + C.accent("▌ ") + bold(C.text("Server log")) + dim(`  ${rows.length} lines · ${path.basename(LOG_FILE)}`) + "\n\n"
  );
  for (const row of rows) {
    const clean = stripAnsi(row);
    const isErr = /error|fail|fatal|exception/i.test(clean);
    const painter = isErr ? C.red : C.gray;
    process.stdout.write("  " + painter(truncate(clean, width)) + "\n");
  }
  process.stdout.write("\n");
  return true;
}

function resolveCommand(token) {
  const key = String(token || "").toLowerCase().replace(/^-+/, "");
  if (!key) return null;
  return COMMANDS.find((c) => c.name === key || c.aliases.includes(key)) || null;
}

async function execute(id, args) {
  const flags = args.filter((a) => a.startsWith("-"));
  const positional = args.filter((a) => !a.startsWith("-"));
  const wantsBackground = flags.some((f) => ["-b", "--bg", "--background"].includes(f.toLowerCase()));

  switch (id) {
    case "start":
      return wantsBackground ? await actionStartBackground() : await actionStart();
    case "background":
      return await actionStartBackground();
    case "stop":
      return await actionStop();
    case "restart":
      return await actionRestart();
    case "status":
      return await actionStatus();
    case "logs":
      return await actionLogs(Number.parseInt(positional[0], 10));
    case "uninstall":
      return await actionUninstall();
    case "help":
      printHelp();
      return true;
    case "version":
      process.stdout.write(`vyssh ${pkg.version}\n`);
      return true;
    default:
      return false;
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    const ok = await actionStart();
    process.exit(ok ? 0 : 1);
  }

  const cmd = resolveCommand(argv[0]);
  if (!cmd) {
    process.stdout.write(
      "\n  " + C.red(`Unknown command: ${truncate(argv[0], 30)}`) + "\n  " + dim("Run vyssh help to see the available commands.") + "\n\n"
    );
    process.exit(1);
  }

  const ok = await execute(cmd.id, argv.slice(1));
  process.exit(ok ? 0 : 1);
}

process.on("exit", () => {
  leaveScreen();
});

const onTerminate = () => {
  if (monitorStop) {
    monitorStop();
    return;
  }
  setRawMode(false);
  leaveScreen();
  process.stdout.write("\n");
  process.exit(0);
};

process.on("SIGINT", onTerminate);
process.on("SIGTERM", onTerminate);
process.on("SIGHUP", onTerminate);

process.on("uncaughtException", (err) => {
  leaveScreen();
  printCard("An error occurred", C.red, [{ label: "Cause", value: err.message, painter: C.red }]);
  process.exit(1);
});

module.exports = { renderServerMonitor, renderWaitingScreen };

// Only auto-run when invoked as a CLI (not when `require`d in tests), so
// `node src/cli.js ...` works and `require("./src/cli.js")` does not start
// a server or enter raw mode.
if (require.main === module) {
  main().catch((err) => {
    leaveScreen();
    process.stderr.write(String(err && err.stack ? err.stack : err) + "\n");
    process.exit(1);
  });
}