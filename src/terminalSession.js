// Sesi terminal SSH yang menetap di sisi server.
//
// - Satu shell (PTY) dibuka lewat SSHManager dan TIDAK ditutup saat klien
//   WebSocket pergi, sehingga reload halaman / putus sebentar tidak
//   menghilangkan sesi.
// - Semua keluaran disimpan pada buffer (scrollback) dan dikirim ulang
//   (replay) ke klien yang menyambung ulang.
// - Sesi hanya berakhir bila SSH-nya putus atau pengguna meminta sesi baru.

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

  // Buka shell bila belum ada; klien yang menyambung ulang memakai sesi yang sama.
  open() {
    if (this.closed) return Promise.reject(new Error("Sesi terminal sudah ditutup"));
    if (this.stream) return Promise.resolve(this.stream);
    if (this.pending) return this.pending;

    this.pending = this.sshManager
      .openShell({ cols: 80, rows: 24, term: "xterm-256color" })
      .then((stream) => {
        if (this.closed) {
          stream.destroy();
          throw new Error("Sesi terminal sudah ditutup");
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
          const note = "\r\n\x1b[2m[SES] Sesi baru dibuat — riwayat sebelumnya tetap tersimpan.\x1b[0m\r\n";
          this.push(note);
          this.broadcast(note);
        }

        this.logger.info("[Terminal] Sesi terminal dibuka");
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

  // Sambungkan satu klien WebSocket: kirim scrollback dulu, lalu daftarkan.
  async attach(ws) {
    try {
      await this.open();
    } catch (err) {
      this.logger.error("[Terminal] Gagal membuka shell:", err.message);
      if (ws.readyState === 1) {
        try {
          ws.send("\r\n[SSH ERROR] Koneksi gagal\r\n");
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
      `[Terminal] Klien terpasang (${this.clients.size} aktif, sesi ${this.isAlive ? "berjalan" : "mati"})`
    );
    return true;
  }

  detach(ws) {
    if (!this.clients.delete(ws)) return;
    // Sesi sengaja tidak ditutup: menunggu klien berikutnya (reload halaman).
    this.logger.info(`[Terminal] Klien lepas (${this.clients.size} aktif, sesi tetap tersimpan)`);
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

  // PID shell sesi terminal (dipakai untuk menyaring port agar hanya proses
  // yang dijalankan dari terminal VySSH yang tampil). Hasil di-cache.
  async resolveShellPids() {
    if (!this.stream) return [];
    if (this.shellPids.length) return this.shellPids;
    if (this.pidProbe) return this.pidProbe;

    this.pidProbe = (async () => {
      try {
        const pids = await this.sshManager.findShellPids();
        if (Array.isArray(pids) && pids.length && this.stream) {
          this.shellPids = pids;
          this.logger.info(`[Terminal] PID shell sesi terminal: ${pids.join(", ")}`);
        }
      } catch (err) {
        this.logger.warn("[Terminal] Gagal deteksi PID shell:", err.message);
      } finally {
        this.pidProbe = null;
      }
      return this.shellPids;
    })();

    return this.pidProbe;
  }

  // Paksa sesi baru (tombol "Sesi baru"): tutup shell lama, buffer dibersihkan.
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
    this.buffer = "\r\n\x1b[2m[SES] Sesi baru diminta — terminal dibersihkan.\x1b[0m\r\n";
    this.broadcast(this.buffer);
    this.logger.info("[Terminal] Sesi direset oleh pengguna");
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
    this.logger.info("[Terminal] Sesi terminal ditutup");
  }

  // Shell berakhir (SSH putus / keluar dari shell): beri tahu klien lalu
  // tutup koneksi mereka agar UI otomatis mencoba ulang saat SSH kembali.
  handleEnd(stream) {
    if (this.stream !== stream) return;
    this.stream = null;
    this.createdAt = null;
    this.shellPids = [];

    const note = "\r\n\x1b[2m[SES] Sesi terminal berakhir (SSH terputus). Menyiapkan sesi baru...\x1b[0m\r\n";
    this.push(note);
    this.broadcast(note);
    this.logger.warn("[Terminal] Sesi terminal berakhir");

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
