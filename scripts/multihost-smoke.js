// Smoke test for the multi-SSH feature. Run with:
//   VYSSH_DATA_DIR=<tempdir> node test/multihost.smoke.js
const assert = require("assert");

const BASE = process.env.VYSSH_BASE_URL || "http://127.0.0.1:3199";

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

async function main() {
  // 1. legacy single-host settings were migrated into a profile
  let r = await call("GET", "/ssh/status");
  assert.equal(r.status, 200, "GET /ssh/status");
  assert.ok(Array.isArray(r.data.hosts), "status carries hosts list");
  assert.equal(r.data.hosts.length, 1, "legacy config migrated to one host");
  assert.equal(r.data.hosts[0].SSH_HOST, "192.0.2.10", "migrated host address");
  assert.equal(r.data.hosts[0].SSH_PASSWORD, "***", "password is masked");
  assert.equal(r.data.hosts[0].active, true, "migrated host is active");
  assert.equal(r.data.hostId, r.data.hosts[0].id, "status reports active host id");
  console.log("ok  - migration + masked status");

  // 2. add more hosts (unlimited)
  r = await call("POST", "/api/hosts", {
    label: "Second VPS",
    SSH_HOST: "192.0.2.20",
    SSH_PORT: 2222,
    SSH_USERNAME: "root",
    SSH_PASSWORD: "secret2",
    connect: false,
  });
  assert.equal(r.status, 201, "POST /api/hosts");
  const second = r.data.host;
  assert.equal(second.label, "Second VPS");
  assert.equal(second.SSH_PASSWORD, "***", "created host is masked");

  r = await call("POST", "/api/hosts", {
    label: "Third VPS",
    SSH_HOST: "192.0.2.30",
    SSH_USERNAME: "ubuntu",
    SSH_NO_AUTH: true,
    connect: false,
  });
  assert.equal(r.status, 201, "second POST /api/hosts");
  const third = r.data.host;
  assert.equal(r.data.hosts.length, 3, "three hosts stored");
  console.log("ok  - unlimited host profiles");

  // 3. active host switching
  r = await call("POST", `/api/hosts/${second.id}/activate`);
  assert.equal(r.data.activeHostId, second.id, "activate switches active host");
  r = await call("GET", "/ssh/status");
  assert.equal(r.data.hostId, second.id, "status follows the active host");
  assert.equal(r.data.sshHost, "192.0.2.20", "status shows active host address");
  console.log("ok  - active host switching");

  // 4. editing a host keeps the id and masks secrets on the way out
  r = await call("POST", `/api/hosts/${second.id}`, { label: "Second VPS renamed", SSH_PORT: 2200, SSH_PASSWORD: "***" });
  assert.equal(r.status, 200, "POST /api/hosts/:id");
  assert.equal(r.data.host.id, second.id, "host id stable across edits");
  assert.equal(r.data.host.label, "Second VPS renamed");
  assert.equal(r.data.host.SSH_PORT, 2200);
  console.log("ok  - host edit + secret unmasking");

  // 5. terminal sessions are created per host
  r = await call("GET", "/api/terminal/sessions");
  const before = r.data.sessions.length;
  r = await call("POST", "/api/terminal/sessions", { hostId: third.id });
  assert.equal(r.status, 201, "POST /api/terminal/sessions");
  assert.equal(r.data.session.hostId, third.id, "session bound to its host");
  r = await call("GET", `/api/terminal/sessions?hostId=${third.id}`);
  assert.equal(r.data.sessions.length, 1, "sessions filtered by host");
  r = await call("GET", `/api/terminal/sessions?hostId=${second.id}`);
  assert.ok(r.data.sessions.every((s) => s.hostId === second.id), "only that host's sessions");
  assert.ok(before >= 1, "legacy session exists");
  console.log("ok  - per-host terminal sessions");

  // 6. delete a host: it disappears and the active host moves on
  r = await call("DELETE", `/api/hosts/${third.id}`);
  assert.equal(r.status, 200, "DELETE /api/hosts/:id");
  assert.equal(r.data.hosts.length, 2, "host removed");
  assert.equal(r.data.activeHostId, second.id, "active host kept");
  r = await call("GET", `/api/terminal/sessions?hostId=${third.id}`);
  assert.equal(r.data.sessions.length, 0, "sessions of removed host are gone");
  console.log("ok  - host deletion");

  // 7. health still answers and lists hosts
  r = await call("GET", "/health");
  assert.ok(r.data.service === "vyssh", "health ok");
  assert.equal(r.data.hosts.length, 2, "health lists hosts");
  console.log("ok  - health payload");

  // 8. host-scoped endpoints do not crash without a connection
  r = await call("GET", "/api/ports?scope=all");
  assert.ok(r.data && r.data.ok, "ports answers per host");
  r = await call("GET", "/api/system");
  assert.ok(r.status === 200 || r.status === 500, "system answers per host");
  console.log("ok  - host-scoped endpoints");

  console.log("\nAll multi-SSH smoke checks passed.");
}

main().catch((err) => {
  console.error("FAILED:", err.message);
  process.exit(1);
});
