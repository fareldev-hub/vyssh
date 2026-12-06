"use strict";


const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shellQuote = (value) => `'${String(value).replace(/'/g, `'\\''`)}'`;

const TOOLS_CACHE_MS = 5 * 60 * 1000;

class TunnelManager {
  constructor(sshManager, logger = console) {
    this.sshManager = sshManager;
    this.logger = logger;
    this.toolsCache = null; 
  }

  exec(cmd, timeout = 20000) {
    return this.sshManager.exec(cmd, { timeout });
  }

  async detectTools(force = false) {
    if (!force && this.toolsCache && Date.now() - this.toolsCache.at < TOOLS_CACHE_MS) {
      return this.toolsCache;
    }
    const script = [
      'NG=$(command -v ngrok || true)',
      '[ -x "$HOME/.local/bin/ngrok" ] && NG="$HOME/.local/bin/ngrok"',
      'TOKEN=no',
      'grep -qs authtoken "$HOME/.config/ngrok/ngrok.yml" "$HOME/.ngrok2/ngrok.yml" 2>/dev/null && TOKEN=yes',
      'echo "ngrok=$NG"',
      'echo "token=$TOKEN"'
    ].join("\n");
    try {
      const r = await this.exec(script, 10000);
      const get = (k) => {
        const m = String(r.stdout || "").match(new RegExp(`^${k}=(.*)$`, "m"));
        return m ? m[1].trim() : "";
      };
      this.toolsCache = {
        at: Date.now(),
        ngrok: get("ngrok"),
        ngrokTokenFile: get("token") === "yes"
      };
    } catch (err) {
      this.toolsCache = { at: Date.now(), ngrok: "", ngrokTokenFile: false };
    }
    return this.toolsCache;
  }

  async ensureNgrok() {
    const tools = await this.detectTools(true);
    if (tools.ngrok) return tools.ngrok;

    const script = [
      'set -e',
      'mkdir -p "$HOME/.local/bin"',
      'case "$(uname -m)" in',
      '  aarch64|arm64) URL="https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-arm64.tgz" ;;',
      '  x86_64|amd64) URL="https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-amd64.tgz" ;;',
      '  *) echo "Server architecture is not yet supported by the automatic installer" >&2; exit 1 ;;',
      'esac',
      'curl -fsSL --retry 2 --connect-timeout 15 "$URL" -o "$HOME/.local/bin/ngrok.tgz"',
      'tar -xzf "$HOME/.local/bin/ngrok.tgz" -C "$HOME/.local/bin" ngrok',
      'chmod 700 "$HOME/.local/bin/ngrok"',
      'rm -f "$HOME/.local/bin/ngrok.tgz"',
      'echo "$HOME/.local/bin/ngrok"'
    ].join("\n");
    const result = await this.exec(script, 180000);
    const bin = String(result.stdout || "").trim().split(/\r?\n/).pop();
    if (result.code !== 0 || !bin || !bin.endsWith("/ngrok")) {
      throw new Error("Failed to install Ngrok automatically on the SSH server");
    }
    this.toolsCache = null;
    return bin;
  }

  async hasNgrokToken() {
    try {
      const tools = await this.detectTools(true);
      return Boolean(tools.ngrokTokenFile);
    } catch (_) {
      return false;
    }
  }

  async startTunnel({ port, provider, ngrokToken }) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) {
      throw new Error("Invalid port (1-65535)");
    }

    if (provider === "tunnl" || provider === "tunnl.gg" || provider === "proxy.tunnl.gg") return this.startTunnl(n);
    if (provider === "serveo" || provider === "serveo.net") return this.startServeo(n);
    if (provider === "localhost.run") return this.startLocalhostRun(n);
    if (provider !== "ngrok") throw new Error(`Unknown tunnel provider: ${provider}`);

    const tools = await this.detectTools(true);
    const token = String(ngrokToken || "").trim();
    if (!token && !tools.ngrokTokenFile) {
      throw new Error("Ngrok token is empty and the default token is not yet stored on the SSH server");
    }
    const bin = await this.ensureNgrok();
    if (token) {
      const configured = await this.exec(
        `${shellQuote(bin)} config add-authtoken ${shellQuote(token)} >/dev/null 2>&1`,
        20000
      );
      if (configured.code !== 0) throw new Error("Ngrok rejected the provided token");
    }

    const log = `/tmp/vyssh-ngrok-${n}.log`;
    const start = await this.exec(
      `nohup ${shellQuote(bin)} http ${n} --log=stdout > ${log} 2>&1 < /dev/null & echo $!`,
      20000
    );
    const pid = Number(String(start.stdout || "").trim().split(/\r?\n/).pop());
    for (let i = 0; i < 10; i++) {
      await sleep(2000);
      const api = await this.exec(
        `curl -s -m3 http://127.0.0.1:4040/api/tunnels 2>/dev/null || true`,
        8000
      );
      let url = "";
      try {
        const data = JSON.parse(String(api.stdout || "{}"));
        const tunnels = (data && data.tunnels) || [];
        const match = tunnels.find((t) => {
          const addr = String((t && t.config && t.config.addr) || "");
          return addr.endsWith(`:${n}`) || addr === `localhost:${n}`;
        });
        url = match && match.public_url ? String(match.public_url) : "";
      } catch (_) {}
      if (!url) {
        const logResult = await this.exec(
          `grep -oE 'url=https://[^ "]+' ${log} 2>/dev/null | head -1 | cut -d= -f2`,
          8000
        );
        url = String(logResult.stdout || "").trim();
      }
      if (url) {
        this.logger.info(`[Tunnel] Ngrok active for port ${n} (pid ${pid})`);
        return { ok: true, url, pid, logFile: log, provider: "ngrok" };
      }
      if (pid && !(await this.isAlive(pid))) break;
    }
    if (pid) await this.stopTunnel(pid);
    return {
      ok: false,
      pid,
      logFile: log,
      provider: "ngrok",
      message: "Ngrok URL has not appeared yet — check the token and remote log"
    };
  }

  async startTunnl(n) {
    const log = `/tmp/vyssh-tunnl-${n}.log`;
    const start = await this.exec(
      `nohup ssh -t -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o TCPKeepAlive=yes -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -R 80:localhost:${n} proxy.tunnl.gg > ${log} 2>&1 < /dev/null & echo $!`,
      20000
    );
    const pid = Number(String(start.stdout || "").trim().split(/\r?\n/).pop());
    for (let i = 0; i < 15; i++) {
      await sleep(2000);
      const logResult = await this.exec(`cat ${log} 2>/dev/null || true`, 8000);
      const url = parseTunnelUrl(String(logResult.stdout || "") + "\n" + String(logResult.stderr || ""));
      if (url) {
        this.logger.info(`[Tunnel] proxy.tunnl.gg active for port ${n} (pid ${pid})`);
        return { ok: true, url, pid, logFile: log, provider: "tunnl" };
      }
      if (pid && !(await this.isAlive(pid))) break;
    }
    if (pid) await this.stopTunnel(pid);
    return {
      ok: false,
      pid,
      logFile: log,
      provider: "tunnl",
      message: "proxy.tunnl.gg URL has not appeared yet — check SSH access to proxy.tunnl.gg and the remote log"
    };
  }

  async startServeo(n) {
    const log = `/tmp/vyssh-serveo-${n}.log`;
    const start = await this.exec(
      `nohup ssh -N -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -R 80:localhost:${n} serveo.net > ${log} 2>&1 < /dev/null & echo $!`,
      20000
    );
    const pid = Number(String(start.stdout || "").trim().split(/\r?\n/).pop());
    for (let i = 0; i < 15; i++) {
      await sleep(2000);
      const logResult = await this.exec(`cat ${log} 2>/dev/null || true`, 8000);
      const url = parseTunnelUrl(String(logResult.stdout || "") + "\n" + String(logResult.stderr || ""));
      if (url) {
        this.logger.info(`[Tunnel] serveo.net active for port ${n} (pid ${pid})`);
        return { ok: true, url, pid, logFile: log, provider: "serveo" };
      }
      if (pid && !(await this.isAlive(pid))) break;
    }
    if (pid) await this.stopTunnel(pid);
    return {
      ok: false,
      pid,
      logFile: log,
      provider: "serveo",
      message: "serveo.net URL has not appeared yet — check SSH access to serveo.net and the remote log"
    };
  }

  async startLocalhostRun(n) {
    const log = `/tmp/vyssh-localhostrun-${n}.log`;
    const start = await this.exec(
      `nohup ssh -N -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes -o ConnectTimeout=15 -R 80:localhost:${n} localhost.run > ${log} 2>&1 < /dev/null & echo $!`,
      20000
    );
    const pid = Number(String(start.stdout || "").trim().split(/\r?\n/).pop());
    for (let i = 0; i < 15; i++) {
      await sleep(2000);
      const logResult = await this.exec(`cat ${log} 2>/dev/null || true`, 8000);
      const url = parseTunnelUrl(String(logResult.stdout || "") + "\n" + String(logResult.stderr || ""));
      if (url) {
        this.logger.info(`[Tunnel] localhost.run active for port ${n} (pid ${pid})`);
        return { ok: true, url, pid, logFile: log, provider: "localhost.run" };
      }
      if (pid && !(await this.isAlive(pid))) break;
    }
    if (pid) await this.stopTunnel(pid);
    return {
      ok: false,
      pid,
      logFile: log,
      provider: "localhost.run",
      message: "localhost.run URL has not appeared yet — check SSH access to localhost.run and the remote log"
    };
  }

  async isAlive(pid) {
    if (!pid) return false;
    try {
      const r = await this.exec(`kill -0 ${Number(pid)} 2>/dev/null && echo up || echo down`, 8000);
      return String(r.stdout || "").includes("up");
    } catch (_) {
      return false;
    }
  }

  async alivePids(pids) {
    const list = (pids || []).map(Number).filter((p) => Number.isInteger(p) && p > 0);
    if (!list.length) return new Set();
    try {
      const r = await this.exec(
        `for p in ${list.join(" ")}; do kill -0 $p 2>/dev/null && echo "$p up"; done`,
        10000
      );
      const alive = new Set();
      for (const line of String(r.stdout || "").split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+) up$/);
        if (m) alive.add(Number(m[1]));
      }
      return alive;
    } catch (_) {
      return new Set(); 
    }
  }

  async stopTunnel(pid) {
    const p = Number(pid);
    if (!Number.isInteger(p) || p <= 0) return false;
    await this.exec(`kill ${p} 2>/dev/null; sleep 1; kill -9 ${p} 2>/dev/null; true`, 12000);
    this.logger.info(`[Tunnel] Tunnel pid ${p} stopped`);
    return true;
  }
}

function parseTunnelUrl(output) {
  const text = String(output || "");
  const domains = "(?:tunnl\\.gg|serveo\\.net|lhr\\.life|localhost\\.run)";
  const re = new RegExp(`https?://[A-Za-z0-9-]+\\.${domains}(?::\\d+)?[^\\s"'<>]*`, "i");
  const m = text.match(re);
  if (m) return m[0];
  const fallback = text.match(new RegExp(`https?://[A-Za-z0-9.-]+\\.${domains}(?::\\d+)?[^\\s"'<>]*`, "i"));
  return fallback ? fallback[0] : "";
}

module.exports = TunnelManager;
