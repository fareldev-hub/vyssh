"use strict";

const crypto = require("crypto");
const ngrok = require("@ngrok/ngrok");

class ProjectTunnelManager {
  constructor(logger = console) {
    this.logger = logger;
    this.listener = null;
    this.port = null;
    this.url = "";
    this.username = "";
    this.password = "";
    this.pending = null;
  }

  getStatus() {
    return {
      connected: Boolean(this.listener),
      port: this.port,
      url: this.url,
      username: this.username,
      password: this.password
    };
  }

  async connect(port, authtoken) {
    const targetPort = Number(port);
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw new Error("Port proyek tidak valid");
    }
    if (!String(authtoken || "").trim()) {
      throw new Error("Isi Ngrok Authtoken di Settings terlebih dahulu");
    }
    if (this.listener && this.port === targetPort) return this.getStatus();
    if (this.pending) return this.pending;

    this.pending = (async () => {
      await this.disconnect();
      const username = "vyssh";
      const password = crypto.randomBytes(24).toString("base64url");
      const listener = await ngrok.forward({
        addr: `127.0.0.1:${targetPort}`,
        authtoken: String(authtoken).trim(),
        basic_auth: [`${username}:${password}`]
      });
      this.listener = listener;
      this.port = targetPort;
      this.url = listener.url();
      this.username = username;
      this.password = password;
      this.logger.info(`[Ngrok] Project tunnel aktif untuk port ${targetPort}`);
      return this.getStatus();
    })().finally(() => {
      this.pending = null;
    });

    return this.pending;
  }

  async disconnect() {
    const listener = this.listener;
    this.listener = null;
    this.port = null;
    this.url = "";
    this.username = "";
    this.password = "";
    if (listener) {
      await listener.close();
      this.logger.info("[Ngrok] Project tunnel dihentikan");
    }
  }
}

module.exports = ProjectTunnelManager;