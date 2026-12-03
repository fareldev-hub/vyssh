// SSH terminal session that persists on the server side.
//
// - One shell (PTY) is opened through SSHManager and is NOT closed when the
//   WebSocket client goes away, so a page reload / brief disconnect does not
//   lose the session.
// - All output is stored in a buffer (scrollback) and replayed to clients
//   that reconnect.
// - The session only ends when its SSH disconnects or the user requests a
//   new session.

const MAX_BUFFER_CHARS = 150000;

class TerminalSession {
  constructor(sshManager, logger = console) {
    this.sshManager = sshManager;
    this.logger = logger;
    this.stream = null;
    this.buffer = "";
    this.clients = new Set();
    this.pending = null;
    this.createdAt = null;
    this.shellPids = [];
    this.pidProbe = null;
    this.closed = false;
  }

  get attachedClients() {
    return this.clients.size;
  }

  get isAlive() {
    return Boolean(this.stream);
  }

  // Open the shell if none exists yet; reconnecting clients use the same session.
  open() {
    if (this.closed) return Promise.reject(new Error("Terminal session already closed"));
    if (this.stream) return Promise.resolve(this.stream);
    if (this.pending) return this.pending;

    this.pending = this.sshManager
      .openShell({ cols: 80, rows: 24, term: "xterm-256color" })
      .then((stream) => {
        if (this.closed) {
          stream.destroy();
          throw new Error("Terminal session already closed");
        }
        this.stream = stream;
        this.createdAt = Date.now();
        this.shellPids = [];

        const onData = (chunk) => {
          if (this.stream !== stream) return;
          const text = chunk.toString("utf8");
          this.push(text);
          this.broadcast(text);
        };

        stream.on("data", onData);
        if (stream.stderr) stream.stderr.on("data", onData);

        const onEnd = () => this.handleEnd(stream);
        stream.on("close", onEnd);
        stream.on("exit", onEnd);
        stream.on("error", (err) => {
          this.logger.warn("[Terminal] Error stream:", err.message);
          onEnd();
        });

        if (this.buffer) {
          const note = "\r\n\x1b[2m[SES] New session created — previous history is kept.\x1b[0m\r\n";
          this.push(note);
          this.broadcast(note);
        }

        this.logger.info("[Terminal] Terminal session opened");
        return stream;
      })
      .finally(() => {
        this.pending = null;
      });

    return this.pending;
  }

  push(text) {
    if (!text) return;
    this.buffer += text;
    if (this.buffer.length > MAX_BUFFER_CHARS) {
      this.buffer = this.buffer.slice(this.buffer.length - MAX_BUFFER_CHARS);
    }
  }

  broadcast(text) {
    if (!text) return;
    for (const client of this.clients) {
      if (client.readyState === 1) {
        try {
          client.send(text);
        } catch (_) {}
      }
    }
  }

  // Connect one WebSocket client: send the scrollback first, then register it.
  async attach(ws) {
    try {
      await this.open();
    } catch (err) {
      this.logger.error("[Terminal] Failed to open shell:", err.message);
      if (ws.readyState === 1) {
        try {
          ws.send("\r\n[SSH ERROR] Connection failed\r\n");
          ws.close();
        } catch (_) {}
      }
      return false;
    }

    if (ws.readyState !== 1) return false;
    if (this.buffer) {
      try {
        ws.send(this.buffer);
      } catch (_) {}
    }
    this.clients.add(ws);
    this.logger.info(
      `[Terminal] Client attached (${this.clients.size} active, session ${this.isAlive ? "running" : "dead"})`
    );
    return true;
  }

  detach(ws) {
    if (!this.clients.delete(ws)) return;
    // The session is intentionally not closed: waiting for the next client (page reload).
    this.logger.info(`[Terminal] Client detached (${this.clients.size} active, session kept)`);
  }

  write(text) {
    if (!this.stream || !text) return;
    try {
      this.stream.write(text);
    } catch (_) {}
  }

  resize(cols, rows) {
    if (!this.stream || !cols || !rows) return;
    try {
      this.stream.setWindow(rows, cols, 0, 0);
    } catch (_) {}
  }

  clearBuffer() {
    this.buffer = "";
  }

  // Terminal session shell PID (used to filter ports so only processes
  // launched from the VySSH terminal are shown). Result is cached.
  async resolveShellPids() {
    if (!this.stream) return [];
    if (this.shellPids.length) return this.shellPids;
    if (this.pidProbe) return this.pidProbe;

    this.pidProbe = (async () => {
      try {
        const pids = await this.sshManager.findShellPids();
        if (Array.isArray(pids) && pids.length && this.stream) {
          this.shellPids = pids;
          this.logger.info(`[Terminal] Terminal session shell PID: ${pids.join(", ")}`);
        }
      } catch (err) {
        this.logger.warn("[Terminal] Failed to detect shell PID:", err.message);
      } finally {
        this.pidProbe = null;
      }
      return this.shellPids;
    })();

    return this.pidProbe;
  }

  // Force a new session ("New session" button): close the old shell, clear the buffer.
  reset() {
    const stream = this.stream;
    this.stream = null;
    this.createdAt = null;
    this.shellPids = [];
    if (stream) {
      try {
        stream.end();
      } catch (_) {}
      try {
        stream.destroy();
      } catch (_) {}
    }
    this.buffer = "\r\n\x1b[2m[SES] New session requested — terminal cleared.\x1b[0m\r\n";
    this.broadcast(this.buffer);
    this.logger.info("[Terminal] Session reset by user");
  }

  close() {
    this.closed = true;
    const stream = this.stream;
    this.stream = null;
    this.createdAt = null;
    this.shellPids = [];
    this.buffer = "";
    for (const client of this.clients) {
      try { client.close(1000, "session closed"); } catch (_) {}
    }
    this.clients.clear();
    if (stream) {
      try { stream.end(); } catch (_) {}
      try { stream.destroy(); } catch (_) {}
    }
    this.logger.info("[Terminal] Terminal session closed");
  }

  // Shell ends (SSH disconnects / exiting the shell): notify the clients then
  // close their connections so the UI automatically retries when SSH is back.
  handleEnd(stream) {
    if (this.stream !== stream) return;
    this.stream = null;
    this.createdAt = null;
    this.shellPids = [];

    const note = "\r\n\x1b[2m[SES] Terminal session ended (SSH disconnected). Preparing a new session...\x1b[0m\r\n";
    this.push(note);
    this.broadcast(note);
    this.logger.warn("[Terminal] Terminal session ended");

    const sockets = Array.from(this.clients);
    this.clients.clear();
    setTimeout(() => {
      for (const client of sockets) {
        try {
          if (client.readyState === 1) client.close(1000, "session ended");
        } catch (_) {}
      }
    }, 150);
  }
}

module.exports = TerminalSession;
