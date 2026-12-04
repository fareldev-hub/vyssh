"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

// The code root (where src/, public/, private/, node_modules live).
const ROOT = path.resolve(__dirname, "..");

// Runtime data is kept outside the package so it survives `npm update`
// and `npm uninstall`. Both the npm install and the GitHub (install.sh)
// install use the same location: ~/.vyssh-data.
const DATA_DIR = process.env.VYSSH_DATA_DIR
  ? path.resolve(process.env.VYSSH_DATA_DIR)
  : path.join(os.homedir(), ".vyssh-data");

// Legacy locations used by older releases / older GitHub installs.
const LEGACY_DIR = ROOT;

const paths = {
  dataDir: DATA_DIR,
  config: path.join(DATA_DIR, "config.json"),
  log: path.join(DATA_DIR, "app.log"),
  pid: path.join(DATA_DIR, "app.pid")
};

function ensureDataDir() {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
  } catch (_) {}
}

// One-time migration: move config.json / app.log / app.pid from the old
// in-project location to the persistent data directory if they are not
// already there.
function migrateLegacyFiles() {
  ensureDataDir();
  for (const [name, dest] of [
    ["config.json", paths.config],
    ["app.log", paths.log],
    ["app.pid", paths.pid]
  ]) {
    const src = path.join(LEGACY_DIR, name);
    if (fs.existsSync(src) && !fs.existsSync(dest)) {
      try {
        fs.copyFileSync(src, dest);
        try { fs.unlinkSync(src); } catch (_) {}
      } catch (_) {}
    }
  }
}

module.exports = {
  ROOT,
  DATA_DIR,
  LEGACY_DIR,
  paths,
  ensureDataDir,
  migrateLegacyFiles
};
