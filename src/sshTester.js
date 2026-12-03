const { Client } = require("ssh2");
const { buildSshAuth } = require("./sshAuth");

/**
 * One-shot SSH connection test (without dropping the active connection & without auto-reconnect).
 * Returns: { ok, latencyMs, host, port, username, shellOk, error, timestamp }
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
      finish({ ok: false, error: `Timeout after ${Math.round(timeoutMs / 1000)} seconds` });
    }, timeoutMs);

    client.on("ready", () => {
      // Verify light command execution (some servers disable exec)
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
      finish({ ok: false, error: "Connection closed by the server" });
    });

    try {
      client.connect(buildSshAuth(config));
    } catch (err) {
      finish({ ok: false, error: err.message || String(err) });
    }
  });
}

module.exports = { testSshConnection };
