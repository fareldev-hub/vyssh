"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");


const ROOT = path.resolve(__dirname, "..");




const DATA_DIR = process.env.VYSSH_DATA_DIR
  ? path.resolve(process.env.VYSSH_DATA_DIR)
  : path.join(os.homedir(), ".vyssh-data");


const LEGACY_DIR = ROOT;

const paths = {
  dataDir: DATA_DIR,
  db: path.join(DATA_DIR, "db.json"),
  config: path.join(DATA_DIR, "config.json"),
  log: path.join(DATA_DIR, "app.log"),
  pid: path.join(DATA_DIR, "app.pid"),
  env: path.join(DATA_DIR, ".env"),
  envTypes: path.join(DATA_DIR, ".env-types.json"),
  metrics: path.join(DATA_DIR, "metrics.json")
};

function ensureDataDir() {
  try {
    fs.mkdirSync(paths.dataDir, { recursive: true });
  } catch (_) {}
}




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
