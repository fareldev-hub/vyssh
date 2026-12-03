const fs = require("fs");

// Build the auth object for the ssh2 Client from the SSHManager configuration.
function buildSshAuth(config) {
  const auth = {
    host: config.host,
    port: config.port,
    username: config.username,
    keepaliveInterval: config.keepaliveIntervalMs,
    keepaliveCountMax: 3,
    readyTimeout: config.readyTimeoutMs
  };

  const hasPrivateKey = !!config.privateKey;
  const hasPrivateKeyPath = !!config.privateKeyPath;
  const hasPassword = config.password !== undefined && config.password !== "";

  if (hasPrivateKey) {
    auth.privateKey = config.privateKey;
  } else if (hasPrivateKeyPath) {
    auth.privateKey = fs.readFileSync(config.privateKeyPath);
  } else if (config.noAuth) {
    auth.authHandler = (_methodsLeft, _partialSuccess, callback) => {
      callback({ type: "none", username: config.username });
    };
  } else if (hasPassword) {
    auth.password = config.password;
  } else if (config.password === "") {
    auth.authHandler = (_methodsLeft, _partialSuccess, callback) => {
      callback({ type: "none", username: config.username });
    };
  } else {
    throw new Error(
      "Incomplete SSH configuration: set SSH_PASSWORD, SSH_PRIVATE_KEY_PATH/SSH_PRIVATE_KEY, or set SSH_NO_AUTH=true"
    );
  }

  return auth;
}

module.exports = { buildSshAuth };
