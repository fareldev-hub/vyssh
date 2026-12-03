const { Client } = require("ssh2");
const { buildSshAuth } = require("./sshAuth");

/**
 * Uji koneksi SSH sekali jalan (tanpa memutus koneksi aktif & tanpa auto-reconnect).
 * Mengembalikan: { ok, latencyMs, host, port, username, shellOk, error, timestamp }
 */
function testSshConnection(config, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
  const startedAt = Date.now();

  return new Promise((resolve) => {
    let settled = false;
    const client = new Client();

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { client.end(); } catch (_) {}
      resolve({
        ok: !!result.ok,
        latencyMs: Date.now() - startedAt,
        host: config.host,
        port: config.port,
        username: config.username,
        shellOk: !!result.shellOk,
        error: result.error || null,
        timestamp: new Date().toISOString()
      });
    };

    const timer = setTimeout(() => {
      finish({ ok: false, error: `Timeout setelah ${Math.round(timeoutMs / 1000)} detik` });
    }, timeoutMs);

    client.on("ready", () => {
      // Verifikasi eksekusi command ringan (beberapa server menonaktifkan exec)
      client.exec("echo vyssh-ok", (err, stream) => {
        if (err) return finish({ ok: true, shellOk: false });
        let out = "";
        stream.on("data", (d) => { out += d.toString(); });
        stream.stderr.on("data", () => {});
        stream.on("close", () => finish({ ok: true, shellOk: out.indexOf("vyssh-ok") !== -1 }));
      });
    });

    client.on("error", (err) => {
      finish({ ok: false, error: err.message || String(err) });
    });

    client.on("close", () => {
      finish({ ok: false, error: "Koneksi ditutup oleh server" });
    });

    try {
      client.connect(buildSshAuth(config));
    } catch (err) {
      finish({ ok: false, error: err.message || String(err) });
    }
  });
}

module.exports = { testSshConnection };
