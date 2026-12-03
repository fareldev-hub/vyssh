const net = require("net");
const { Client } = require("ssh2");
const { buildSshAuth } = require("./sshAuth");

class SSHManager {
  constructor(config, logger = console) {
    this.config = config;
    this.logger = logger;

    this.client = null;
    this.forwardServer = null;
    this.status = "disconnected"; 
    this.lastError = null;
    this.connectedAt = null;
    this.reconnectTimer = null;
    this.reconnectAttempt = 0;
    this.manualStop = false;
  }

  updateConfig(config) {
    this.config = config;
  }

  getStatus() {
    const lf = this.config.localForward || {};
    return {
      status: this.status,
      connectedAt: this.connectedAt,
      lastError: this.lastError,
      reconnectAttempt: this.reconnectAttempt,
      sshHost: this.config.host,
      sshPort: this.config.port,
      sshUsername: this.config.username,
      localForwardEnabled: !!lf.enabled,
      localForward: lf.enabled
        ? {
            host: lf.host,
            port: lf.port,
            remoteHost: lf.remoteHost,
            remotePort: lf.remotePort,
          }
        : null,
    };
  }

  buildAuthConfig() {
    return buildSshAuth(this.config);
  }

  async start() {
    this.manualStop = false;
    this.clearReconnectTimer();
    return await this.connect();
  }

  async stop() {
    this.manualStop = true;
    this.status = "stopping";
    this.clearReconnectTimer();
    await this.closeForwardServer();

    if (this.client) {
      try {
        this.client.end();
      } catch (_) {
        
      }
      this.client = null;
    }

    this.status = "disconnected";
    this.connectedAt = null;
    this.logger.info("[SSH] Connection stopped");
  }

  clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  async connect() {
    if (this.manualStop) return { ok: false, message: "Stopped" };
    if (this.status === "connecting" || this.status === "connected") {
      return { ok: this.status === "connected", status: this.status };
    }

    this.status = this.reconnectAttempt > 0 ? "reconnecting" : "connecting";
    this.lastError = null;

    const client = new Client();
    this.client = client;

    return await new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      client.on("ready", async () => {
        if (this.manualStop) {
          client.end();
          finish({ ok: false, message: "Stopped" });
          return;
        }

        this.status = "connected";
        this.connectedAt = new Date().toISOString();
        this.reconnectAttempt = 0;
        this.logger.info(
          `[SSH] Connected to ${this.config.username}@${this.config.host}:${this.config.port}`
        );

        try {
          await this.setupForwarding(client);
        } catch (err) {
          this.lastError = err.message;
          this.logger.error("[SSH] Failed to set up port forwarding:", err.message);
        }

        finish({ ok: true, status: this.status });
      });

      client.on("error", (err) => {
        this.lastError = err.message;
        this.logger.error("[SSH] Error:", err.message);
        finish({ ok: false, message: err.message });
      });

      client.on("close", async () => {
        const wasStopping = this.manualStop || this.status === "stopping";
        this.client = null;
        this.connectedAt = null;
        await this.closeForwardServer();

        if (wasStopping) {
          this.status = "disconnected";
          finish({ ok: false, message: "Disconnected" });
          return;
        }

        this.status = "disconnected";
        this.scheduleReconnect();
        finish({ ok: false, message: this.lastError || "Connection closed" });
      });

      try {
        const auth = this.buildAuthConfig();
        client.connect(auth);
      } catch (err) {
        this.lastError = err.message;
        this.logger.error("[SSH] Failed to start connection:", err.message);
        this.client = null;
        this.scheduleReconnect();
        finish({ ok: false, message: err.message });
      }
    });
  }

  scheduleReconnect() {
    if (this.manualStop || this.reconnectTimer) return;

    const exp = Math.min(
      this.config.reconnectMaxMs,
      this.config.reconnectBaseMs * Math.pow(2, this.reconnectAttempt)
    );
    const jitter = Math.floor(Math.random() * 1000);
    const delay = exp + jitter;

    this.reconnectAttempt += 1;
    this.status = "reconnecting";
    this.logger.warn(
      `[SSH] Reconnecting in ${delay}ms (attempt ${this.reconnectAttempt})`
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((err) => {
        this.lastError = err.message;
        this.logger.error("[SSH] Reconnect failed:", err.message);
        this.scheduleReconnect();
      });
    }, delay);
  }

  async setupForwarding(client) {
    await this.closeForwardServer();
    if (!this.config.localForward.enabled) return;

    const { host, port, remoteHost, remotePort } = this.config.localForward;

    this.forwardServer = net.createServer((socket) => {
      if (!this.client || this.status !== "connected") {
        socket.destroy();
        return;
      }

      this.client.forwardOut(
        socket.remoteAddress || "127.0.0.1",
        socket.remotePort || 0,
        remoteHost,
        remotePort,
        (err, stream) => {
          if (err) {
            this.logger.error("[SSH] forwardOut error:", err.message);
            socket.destroy();
            return;
          }

          socket.pipe(stream);
          stream.pipe(socket);

          const cleanup = () => {
            socket.destroy();
            stream.destroy();
          };

          socket.on("error", cleanup);
          stream.on("error", cleanup);
        }
      );
    });

    await new Promise((resolve, reject) => {
      this.forwardServer.once("error", reject);
      this.forwardServer.listen(port, host, () => {
        this.forwardServer.off("error", reject);
        this.logger.info(
          `[SSH] Local forward active: ${host}:${port} -> ${remoteHost}:${remotePort}`
        );
        resolve();
      });
    });
  }

  async closeForwardServer() {
    if (!this.forwardServer) return;
    const server = this.forwardServer;
    this.forwardServer = null;

    await new Promise((resolve) => {
      server.close(() => resolve());
    }).catch(() => {});
  }



  ensureConnected() {
    if (!this.client || this.status !== "connected") {
      throw new Error("SSH not connected yet");
    }
    return this.client;
  }

  openShell(options = {}) {
    const client = this.ensureConnected();
    return new Promise((resolve, reject) => {
      client.shell(
        {
          term: options.term || "xterm-256color",
          cols: options.cols || 80,
          rows: options.rows || 24,
        },
        (err, stream) => {
          if (err) return reject(err);
          resolve(stream);
        }
      );
    });
  }

  getSFTP() {
    const client = this.ensureConnected();
    return new Promise((resolve, reject) => {
      client.sftp((err, sftp) => {
        if (err) return reject(err);
        resolve(sftp);
      });
    });
  }

  exec(command, opts = {}) {
    const client = this.ensureConnected();
    return new Promise((resolve, reject) => {
      client.exec(command, opts, (err, stream) => {
        if (err) return reject(err);
        let stdout = "";
        let stderr = "";
        stream.on("data", (d) => (stdout += d.toString()));
        stream.stderr.on("data", (d) => (stderr += d.toString()));
        stream.on("close", (code) => resolve({ code, stdout, stderr }));
      });
    });
  }

  // Detect the terminal session's shell PID: climb from this exec process to the
  // root of the sshd connection (listener), then traverse all of its descendants.
  // Because exec uses a separate SSH connection from `client.shell()`, the two
  // only meet at a common ancestor (the listener process). Candidates = processes
  // that have a tty and are not sshd processes; login shells are prioritized
  // (args starting with "-"), e.g. `-bash` from `client.shell()`.
  async findShellPids() {
    const script = [
      "Q=$$",
      "while [ -n \"$Q\" ] && [ \"$Q\" -gt 1 ] 2>/dev/null; do",
      "  PP=$(ps -o ppid= -p \"$Q\" 2>/dev/null | head -1 | tr -d ' ')",
      "  [ -n \"$PP\" ] || break",
      "  A=$(ps -o args= -p \"$PP\" 2>/dev/null | head -1)",
      "  case \"$A\" in sshd*) Q=$PP ;; *) break ;; esac",
      "done",
      "all=\"$Q\"; level=\"$Q\"",
      "while :; do",
      "  next=\"\"",
      "  for pid in $level; do",
      "    for k in $(pgrep -P \"$pid\" 2>/dev/null); do next=\"$next $k\"; done",
      "  done",
      "  next=$(echo $next)",
      "  [ -n \"$next\" ] || break",
      "  all=\"$all $next\"; level=\"$next\"",
      "done",
      "cands=\"\"",
      "for pid in $all; do",
      "  t=$(ps -o tty= -p \"$pid\" 2>/dev/null | head -1 | tr -d ' ')",
      "  case \"$t\" in \"?\"|\"\") continue ;; esac",
      "  a=$(ps -o args= -p \"$pid\" 2>/dev/null | head -1)",
      "  case \"$a\" in sshd*) continue ;; esac",
      "  cands=\"$cands $pid:$a\"",
      "done",
      "login=\"\"",
      "for entry in $cands; do",
      "  a=${entry#*:}",
      "  case \"$a\" in -*) pid=${entry%%:*}; login=\"$login $pid\" ;; esac",
      "done",
      "echo \"LOGIN:${login:-none}\"",
      "for entry in $cands; do pid=${entry%%:*}; echo \"CAND $pid\"; done"
    ].join("\n");
    const result = await this.exec(script, { timeout: 15000 });
    const stdout = String(result.stdout || "");
    const loginLine = (stdout.match(/^LOGIN:(.*)$/m) || [])[1] || "";
    const loginPids = loginLine.trim() === "none"
      ? []
      : loginLine.trim().split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 1);
    const allPids = (stdout.match(/^CAND\s+(\d+)/gm) || [])
      .map((l) => Number(l.split(/\s+/)[1]))
      .filter((n) => Number.isInteger(n) && n > 1);
    // Priority: login shell; if none, all tty-bearing candidates
    return loginPids.length ? loginPids : allPids;
  }
}

module.exports = SSHManager;
